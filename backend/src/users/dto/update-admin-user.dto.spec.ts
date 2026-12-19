import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { UpdateAdminUserDto } from './update-admin-user.dto';

describe('UpdateAdminUserDto', () => {
  it.each(['email', 'fullName', 'role', 'isActive', 'password'])(
    'rejects explicit null for %s',
    (field) => {
      const errors = validateSync(plainToInstance(UpdateAdminUserDto, { [field]: null }));
      expect(errors.map((error) => error.property)).toContain(field);
    },
  );

  it('accepts omitted fields and valid partial updates, including false', () => {
    expect(validateSync(plainToInstance(UpdateAdminUserDto, {}))).toEqual([]);
    expect(validateSync(plainToInstance(UpdateAdminUserDto, { isActive: false }))).toEqual([]);
  });
});
