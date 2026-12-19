import 'reflect-metadata';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { DataSource, Repository } from 'typeorm';
import { User } from './entities/user.entity';
import { UsersService } from './users.service';

jest.mock('bcrypt', () => ({ hash: jest.fn().mockResolvedValue('password-hash') }));

function makeUser(id: number, role = 'admin'): User {
  return {
    id,
    role,
    isActive: true,
    email: `user${id}@example.com`,
    fullName: `User ${id}`,
    password: 'old-hash',
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

describe('UsersService account writes', () => {
  const emailViolation = () => ({
    driverError: { code: '23505', table: 'users', constraint: 'users_email_key' },
  });
  const unrelatedViolation = () => ({
    driverError: { code: '23505', table: 'users', constraint: 'users_pkey' },
  });

  function fixture() {
    const actor = makeUser(1);
    const target = makeUser(2);
    const queryBuilder = {
      setLock: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue(target),
    };
    const users = {
      findOne: jest.fn().mockResolvedValue(actor),
      createQueryBuilder: jest.fn().mockReturnValue(queryBuilder),
      count: jest.fn().mockResolvedValue(2),
      save: jest.fn(async (user) => user),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    const deleteBuilder = {
      delete: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue(undefined),
    };
    const runner = {
      connect: jest.fn().mockResolvedValue(undefined),
      startTransaction: jest.fn().mockResolvedValue(undefined),
      query: jest.fn().mockResolvedValue(undefined),
      manager: {
        getRepository: jest.fn().mockReturnValue(users),
        createQueryBuilder: jest.fn().mockReturnValue(deleteBuilder),
      },
      commitTransaction: jest.fn().mockResolvedValue(undefined),
      rollbackTransaction: jest.fn().mockResolvedValue(undefined),
      release: jest.fn().mockResolvedValue(undefined),
    };
    const service = new UsersService(
      {} as Repository<User>,
      { createQueryRunner: () => runner } as unknown as DataSource,
    );
    return { actor, target, queryBuilder, users, runner, service };
  }

  it('checks the actor only after obtaining the transaction-scoped lock, and locks target afterwards', async () => {
    const { users, queryBuilder, runner, service } = fixture();
    const result = await service.updateAdminAccount(2, 1, { isActive: false });
    expect(result.isActive).toBe(false);
    expect(runner.startTransaction).toHaveBeenCalledWith('READ COMMITTED');
    expect(runner.query).toHaveBeenCalledWith(
      'SELECT pg_advisory_xact_lock($1::integer, $2::integer)',
      [0x52464d, 1],
    );
    expect(users.findOne).toHaveBeenCalledWith({ where: { id: 1, role: 'admin', isActive: true } });
    expect(runner.query.mock.invocationCallOrder[0]).toBeLessThan(
      users.findOne.mock.invocationCallOrder[0],
    );
    expect(users.findOne.mock.invocationCallOrder[0]).toBeLessThan(
      queryBuilder.setLock.mock.invocationCallOrder[0],
    );
    expect(runner.commitTransaction).toHaveBeenCalledTimes(1);
    expect(runner.release).toHaveBeenCalledTimes(1);
  });

  it('does not let a stale administrator update an account or even obtain a target row lock', async () => {
    const { users, queryBuilder, runner, service } = fixture();
    users.findOne.mockResolvedValue(null);
    await expect(service.updateAdminAccount(2, 1, { role: 'user' })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(queryBuilder.setLock).not.toHaveBeenCalled();
    expect(users.save).not.toHaveBeenCalled();
    expect(runner.rollbackTransaction).toHaveBeenCalledTimes(1);
    expect(runner.release).toHaveBeenCalledTimes(1);
  });

  it('uses the same lock and rejects a stale administrator for delete as well', async () => {
    const { users, runner, service } = fixture();
    users.findOne.mockResolvedValue(null);
    await expect(service.deleteAdminAccount(2, 1)).rejects.toBeInstanceOf(ForbiddenException);
    expect(runner.query).toHaveBeenCalledWith(
      'SELECT pg_advisory_xact_lock($1::integer, $2::integer)',
      [0x52464d, 1],
    );
    expect(users.delete).not.toHaveBeenCalled();
    expect(runner.rollbackTransaction).toHaveBeenCalledTimes(1);
  });

  it('cannot disable or delete the only active administrator through its own account', async () => {
    const { actor, users, queryBuilder, service } = fixture();
    queryBuilder.getOne.mockResolvedValue(actor);
    users.count.mockResolvedValue(1);
    await expect(service.updateAdminAccount(1, 1, { isActive: false })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.updateAdminAccount(1, 1, { role: 'user' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.deleteAdminAccount(1, 1)).rejects.toBeInstanceOf(BadRequestException);
    expect(users.save).not.toHaveBeenCalled();
    expect(users.delete).not.toHaveBeenCalled();
  });

  it('prevents two concurrent administrator mutations using a serialized shared lock and current actor status', async () => {
    const accounts = new Map<number, User>([
      [1, makeUser(1)],
      [2, makeUser(2)],
    ]);
    let tail = Promise.resolve();
    const lockQueries: string[] = [];
    const dataSource = {
      createQueryRunner() {
        let unlock: (() => void) | undefined;
        let acquired = false;
        const users = {
          findOne: async ({ where }) => {
            expect(acquired).toBe(true);
            const user = accounts.get(where.id);
            return user?.role === where.role && user?.isActive === where.isActive
              ? { ...user }
              : null;
          },
          createQueryBuilder: () => ({
            setLock() {
              expect(acquired).toBe(true);
              return this;
            },
            where(_predicate, { id }) {
              this.id = id;
              return this;
            },
            async getOne() {
              return { ...accounts.get(this.id) };
            },
          }),
          count: async () =>
            [...accounts.values()].filter((user) => user.role === 'admin' && user.isActive).length,
          save: async (target: User) => {
            accounts.set(target.id, target);
            return target;
          },
        };
        const releaseLock = () => {
          if (unlock) unlock();
        };
        return {
          connect: async () => undefined,
          startTransaction: async () => undefined,
          query: async (sql: string, keys: number[]) => {
            lockQueries.push(`${sql}:${keys.join(',')}`);
            const previous = tail;
            tail = new Promise<void>((resolve) => {
              unlock = resolve;
            });
            await previous;
            acquired = true;
          },
          manager: { getRepository: () => users },
          commitTransaction: async () => releaseLock(),
          rollbackTransaction: async () => releaseLock(),
          release: async () => undefined,
        };
      },
    };
    const service = new UsersService({} as Repository<User>, dataSource as unknown as DataSource);
    const results = await Promise.allSettled([
      service.updateAdminAccount(2, 1, { isActive: false }),
      service.updateAdminAccount(1, 2, { isActive: false }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejection = results.find(
      (result) => result.status === 'rejected',
    ) as PromiseRejectedResult;
    expect(rejection.reason).toBeInstanceOf(ForbiddenException);
    expect(
      [...accounts.values()].filter((user) => user.role === 'admin' && user.isActive),
    ).toHaveLength(1);
    expect(lockQueries).toHaveLength(2);
    expect(lockQueries[0]).toBe(lockQueries[1]);
  });

  it('translates only the unique email constraint to ConflictException during registration', async () => {
    const repository = {
      createQueryBuilder: () => ({ where: () => ({ getOne: async () => null }) }),
      create: jest.fn((value) => value),
      save: jest.fn(),
    };
    const service = new UsersService(repository as unknown as Repository<User>, {} as DataSource);
    const dto = { email: 'user@example.com', password: 'password', fullName: 'Name' };
    repository.save.mockRejectedValueOnce(emailViolation());
    await expect(service.create(dto)).rejects.toBeInstanceOf(ConflictException);
    const unrelated = unrelatedViolation();
    repository.save.mockRejectedValueOnce(unrelated);
    await expect(service.create(dto)).rejects.toBe(unrelated);
  });

  it('translates only unique email conflicts on update and rolls the transaction back', async () => {
    const { users, queryBuilder, runner, service } = fixture();
    queryBuilder.getOne.mockResolvedValueOnce(makeUser(2)).mockResolvedValueOnce(null);
    users.save.mockRejectedValueOnce(emailViolation());
    await expect(
      service.updateAdminAccount(2, 1, { email: 'new@example.com' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(runner.rollbackTransaction).toHaveBeenCalledTimes(1);
    expect(runner.release).toHaveBeenCalledTimes(1);
    expect(runner.commitTransaction).not.toHaveBeenCalled();
  });
});
