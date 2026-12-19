import {
  Injectable,
  ConflictException,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, QueryRunner, Repository } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { User } from './entities/user.entity';
import { RegisterDto } from '../auth/dto/register.dto';
import { UpdateAdminUserDto } from './dto/update-admin-user.dto';

import { AuditContext, AuditService } from '../audit/audit.service';

// The same transaction-scoped lock protects every administrator update/delete.
// The first component reserves a namespace for RFM Studio, the second is the lock ID.
const ADMIN_ACCOUNT_LOCK = [0x52464d, 1];

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User)
    private usersRepository: Repository<User>,
    private readonly dataSource: DataSource,
    private readonly audit?: AuditService,
  ) {}

  async create(createUserDto: RegisterDto, context?: AuditContext, admin = false): Promise<User> {
    const email = createUserDto.email.trim().toLowerCase();
    const existingUser = await this.usersRepository
      .createQueryBuilder('user')
      .where('LOWER(user.email) = :email', { email })
      .getOne();

    if (existingUser) {
      throw new ConflictException('Пользователь с таким email уже существует');
    }

    if (Buffer.byteLength(createUserDto.password, 'utf8') > 72) {
      throw new BadRequestException('Пароль не должен превышать 72 байта в кодировке UTF-8');
    }

    const hashedPassword = await bcrypt.hash(createUserDto.password, 12);
    const user = this.usersRepository.create({
      email,
      fullName: createUserDto.fullName.trim(),
      password: hashedPassword,
      role: 'user',
    });

    try {
      const audit = this.audit;
      if (audit) {
        return await this.dataSource.transaction(async (manager) => {
          if (admin) {
            await manager.query(
              'SELECT pg_advisory_xact_lock($1::integer, $2::integer)',
              ADMIN_ACCOUNT_LOCK,
            );
            const actor = await manager
              .getRepository(User)
              .findOne({ where: { id: context?.actorId ?? 0, role: 'admin', isActive: true } });
            if (!actor) throw new ForbiddenException('Недостаточно прав для выполнения операции');
          }
          const saved = await manager.getRepository(User).save(user);
          await audit.append(
            {
              type: admin ? 'ACCOUNT_CREATE' : 'AUTH_REGISTER',
              outcome: 'success',
              context: admin || !context ? context : { ...context, actorId: saved.id },
              subjectId: saved.id,
            },
            manager,
          );
          return saved;
        });
      }
      const savedUser = await this.usersRepository.save(user);
      return Array.isArray(savedUser) ? savedUser[0] : savedUser;
    } catch (error) {
      this.throwAccountWriteError(error);
    }
  }

  async findByEmail(email: string): Promise<User | null> {
    return this.usersRepository
      .createQueryBuilder('user')
      .where('LOWER(user.email) = :email', { email: email.trim().toLowerCase() })
      .getOne();
  }

  async getPublicProfile(id: number) {
    const user = await this.usersRepository.findOne({ where: { id } });
    if (!user) {
      throw new NotFoundException('Пользователь не найден');
    }
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
    };
  }

  async getAuthProfile(id: number) {
    const user = await this.usersRepository.findOne({ where: { id, isActive: true } });
    if (!user) return null;
    return { userId: user.id, email: user.email, role: user.role };
  }

  async listAdminAccounts() {
    const users = await this.usersRepository
      .createQueryBuilder('user')
      .select([
        'user.id',
        'user.email',
        'user.fullName',
        'user.role',
        'user.isActive',
        'user.createdAt',
        'user.updatedAt',
      ])
      .orderBy('user.createdAt', 'DESC')
      .addOrderBy('user.id', 'DESC')
      .getMany();
    return users;
  }

  async createAdminAccount(dto: RegisterDto, context?: AuditContext) {
    const user = await this.create(dto, context, true);
    return this.toAdminAccount(user);
  }

  async updateAdminAccount(
    id: number,
    actingUserId: number,
    dto: UpdateAdminUserDto,
    context?: AuditContext,
  ) {
    if (!Object.keys(dto).length) throw new BadRequestException('Укажите поля для изменения');
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction('READ COMMITTED');
    try {
      const users = await this.lockAdminAccounts(runner, actingUserId);
      const target = await users
        .createQueryBuilder('user')
        .setLock('pessimistic_write')
        .where('user.id = :id', { id })
        .getOne();
      if (!target) throw new NotFoundException('Учётная запись не найдена');

      if (target.id === actingUserId && (dto.role === 'user' || dto.isActive === false)) {
        throw new BadRequestException(
          'Нельзя снять права администратора или отключить собственную учётную запись',
        );
      }
      const resultingRole = dto.role ?? target.role;
      const resultingActive = dto.isActive ?? target.isActive;
      if (
        target.role === 'admin' &&
        target.isActive &&
        (resultingRole !== 'admin' || !resultingActive)
      ) {
        const activeAdmins = await users.count({ where: { role: 'admin', isActive: true } });
        if (activeAdmins <= 1)
          throw new ConflictException(
            'Нельзя отключить или понизить последнего активного администратора',
          );
      }

      const wasActive = target.isActive;
      const previousRole = target.role;
      if (dto.email !== undefined) {
        const email = dto.email.trim().toLowerCase();
        const duplicate = await users
          .createQueryBuilder('user')
          .where('LOWER(user.email) = :email', { email })
          .andWhere('user.id <> :id', { id })
          .getOne();
        if (duplicate) throw new ConflictException('Пользователь с таким email уже существует');
        target.email = email;
      }
      if (dto.fullName !== undefined) {
        const fullName = dto.fullName.trim();
        if (fullName.length < 2)
          throw new BadRequestException('Имя должно содержать не менее двух символов');
        target.fullName = fullName;
      }
      if (dto.role !== undefined) target.role = dto.role;
      if (dto.isActive !== undefined) target.isActive = dto.isActive;
      if (dto.password !== undefined) {
        if (Buffer.byteLength(dto.password, 'utf8') > 72) {
          throw new BadRequestException('Пароль не должен превышать 72 байта в кодировке UTF-8');
        }
        target.password = await bcrypt.hash(dto.password, 12);
      }

      const saved = await users.save(target);
      if (this.audit) {
        const event = { outcome: 'success' as const, context, subjectId: id };
        await this.audit.append(
          { ...event, type: 'ACCOUNT_UPDATE', metadata: { fields: Object.keys(dto) } },
          runner.manager,
        );
        if (previousRole !== saved.role)
          await this.audit.append({ ...event, type: 'ACCOUNT_ROLE_CHANGE' }, runner.manager);
        if (wasActive && !saved.isActive)
          await this.audit.append({ ...event, type: 'ACCOUNT_DISABLE' }, runner.manager);
        if (dto.password !== undefined)
          await this.audit.append({ ...event, type: 'ACCOUNT_PASSWORD_RESET' }, runner.manager);
      }
      await runner.commitTransaction();
      return this.toAdminAccount(saved);
    } catch (error) {
      await runner.rollbackTransaction();
      this.throwAccountWriteError(error);
    } finally {
      await runner.release();
    }
  }

  async deleteAdminAccount(id: number, actingUserId: number, context?: AuditContext) {
    if (id === actingUserId)
      throw new BadRequestException('Нельзя удалить собственную учётную запись');
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction('READ COMMITTED');
    try {
      const users = await this.lockAdminAccounts(runner, actingUserId);
      const target = await users
        .createQueryBuilder('user')
        .setLock('pessimistic_write')
        .where('user.id = :id', { id })
        .getOne();
      if (!target) throw new NotFoundException('Учётная запись не найдена');
      if (target.role === 'admin' && target.isActive) {
        const activeAdmins = await users.count({ where: { role: 'admin', isActive: true } });
        if (activeAdmins <= 1)
          throw new ConflictException('Нельзя удалить последнего активного администратора');
      }

      // Remove owned client rows explicitly so their purchases and RFM scores
      // cascade with them; account deletion must not leave orphaned customer data.
      await runner.manager
        .createQueryBuilder()
        .delete()
        .from('clients')
        .where('owner_user_id = :id', { id })
        .execute();
      await users.delete(id);
      await this.audit?.append(
        { type: 'ACCOUNT_DELETE', outcome: 'success', context, subjectId: id },
        runner.manager,
      );
      await runner.commitTransaction();
      return { id, deleted: true };
    } catch (error) {
      await runner.rollbackTransaction();
      throw error;
    } finally {
      await runner.release();
    }
  }

  private async lockAdminAccounts(
    runner: QueryRunner,
    actingUserId: number,
  ): Promise<Repository<User>> {
    await runner.query(
      'SELECT pg_advisory_xact_lock($1::integer, $2::integer)',
      ADMIN_ACCOUNT_LOCK,
    );
    // The guard ran before the request acquired this lock. The actor may have
    // lost administrator rights or been disabled while waiting for it.
    const users = runner.manager.getRepository(User);
    const actor = await users.findOne({
      where: { id: actingUserId, role: 'admin', isActive: true },
    });
    if (!actor) throw new ForbiddenException('Недостаточно прав для выполнения операции');
    return users;
  }

  private throwAccountWriteError(error: unknown): never {
    const driverError = (
      error as { driverError?: { code?: string; table?: string; constraint?: string } }
    )?.driverError;
    // The SQL schema names the unique email constraint users_email_key. Do not
    // turn unrelated database failures into an email collision.
    if (
      driverError?.code === '23505' &&
      driverError.table === 'users' &&
      driverError.constraint === 'users_email_key'
    ) {
      throw new ConflictException('Пользователь с таким email уже существует');
    }
    throw error;
  }

  private toAdminAccount(user: User) {
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      isActive: user.isActive,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  }
}
