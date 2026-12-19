import api from './api';

export interface AdminAccount {
  id: number;
  email: string;
  fullName: string;
  role: 'user' | 'admin';
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AdminAccountUpdate {
  email?: string;
  fullName?: string;
  role?: 'user' | 'admin';
  isActive?: boolean;
  password?: string;
}

export const adminUsersService = {
  async list(): Promise<AdminAccount[]> {
    const response = await api.get<AdminAccount[]>('/users/admin/accounts');
    return response.data;
  },
  async update(id: number, changes: AdminAccountUpdate): Promise<AdminAccount> {
    const response = await api.patch<AdminAccount>(`/users/admin/accounts/${id}`, changes);
    return response.data;
  },
  async create(account: { email: string; fullName: string; password: string }): Promise<AdminAccount> {
    const response = await api.post<AdminAccount>('/users/admin/accounts', account);
    return response.data;
  },
  async remove(id: number): Promise<void> {
    await api.delete(`/users/admin/accounts/${id}`);
  },
};
