import { FormEvent, useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent,
  DialogTitle, FormControl, InputLabel, MenuItem, Paper, Select, Stack, Switch,
  IconButton, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Tooltip, Typography,
} from '@mui/material';
import { AdminPanelSettings, DeleteOutline, EditOutlined, PersonAddAlt1, Refresh } from '@mui/icons-material';
import { useAuthStore } from '../store/authStore';
import { AdminAccount, AdminAccountUpdate, adminUsersService } from '../services/adminUsers.service';
import { getApiErrorMessage } from '../utils/apiErrorMessage';

type AccountDraft = {
  email: string;
  fullName: string;
  role: 'user' | 'admin';
  isActive: boolean;
  password: string;
};

const emptyDraft: AccountDraft = { email: '', fullName: '', role: 'user', isActive: true, password: '' };

export default function AdminUsersPage() {
  const currentUser = useAuthStore(state => state.user);
  const [accounts, setAccounts] = useState<AdminAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState<AdminAccount | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<AccountDraft>(emptyDraft);
  const [saving, setSaving] = useState(false);

  const loadAccounts = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setAccounts(await adminUsersService.list());
    } catch (err) {
      setError(getApiErrorMessage(err, 'Не удалось загрузить учётные записи.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadAccounts(); }, [loadAccounts]);

  const openEdit = (account: AdminAccount) => {
    setCreating(false);
    setEditing(account);
    setDraft({
      email: account.email,
      fullName: account.fullName,
      role: account.role,
      isActive: account.isActive,
      password: '',
    });
  };

  const openCreate = () => {
    setEditing(null);
    setDraft(emptyDraft);
    setError('');
    setCreating(true);
  };

  const saveAccount = async (event: FormEvent) => {
    event.preventDefault();
    if (!editing && !creating) return;
    setSaving(true);
    setError('');
    try {
      let saved: AdminAccount;
      if (creating) {
        saved = await adminUsersService.create({ email: draft.email.trim(), fullName: draft.fullName.trim(), password: draft.password });
        setAccounts(current => [saved, ...current]);
      } else {
        const changes: AdminAccountUpdate = {
          email: draft.email.trim(),
          fullName: draft.fullName.trim(),
          role: draft.role,
          isActive: draft.isActive,
        };
        if (draft.password) changes.password = draft.password;
        saved = await adminUsersService.update(editing!.id, changes);
        setAccounts(current => current.map(account => account.id === saved.id ? saved : account));
      }
      setEditing(null);
      setCreating(false);
      setNotice(creating ? 'Учётная запись создана.' : 'Изменения сохранены.');
    } catch (err) {
      setError(getApiErrorMessage(err, 'Не удалось сохранить изменения.'));
    } finally {
      setSaving(false);
    }
  };

  const deleteAccount = async (account: AdminAccount) => {
    const confirmed = window.confirm(
      `Удалить учётную запись ${account.email}? Её клиентские данные, покупки и результаты анализов также будут удалены.`,
    );
    if (!confirmed) return;
    setError('');
    try {
      await adminUsersService.remove(account.id);
      setAccounts(current => current.filter(item => item.id !== account.id));
      setNotice(`Учётная запись ${account.email} удалена.`);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Не удалось удалить учётную запись.'));
    }
  };

  const formatDate = (value: string) => new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium' }).format(new Date(value));

  return (
    <Box>
      <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ xs: 'stretch', sm: 'center' }} spacing={2} sx={{ mb: 3 }}>
        <Box>
          <Stack direction="row" alignItems="center" spacing={1}>
            <AdminPanelSettings color="primary" />
            <Typography variant="h4" component="h1">Управление учётными записями</Typography>
          </Stack>
          <Typography color="text.secondary" sx={{ mt: 0.75 }}>Просмотр, редактирование и блокировка аккаунтов пользователей.</Typography>
        </Box>
        <Stack direction="row" spacing={1}>
          <Button onClick={openCreate} startIcon={<PersonAddAlt1 />} variant="contained">Создать учётную запись</Button>
          <Button onClick={() => void loadAccounts()} startIcon={<Refresh />} variant="outlined" disabled={loading}>Обновить</Button>
        </Stack>
      </Stack>

      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError('')}>{error}</Alert>}
      {notice && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setNotice('')}>{notice}</Alert>}

      <TableContainer component={Paper} sx={{ border: '1px solid #e7edf3', borderRadius: 3 }}>
        <Table size="small" sx={{ minWidth: 760, tableLayout: 'fixed' }}>
          <TableHead>
            <TableRow>
              <TableCell sx={{ width: '18%' }}>Пользователь</TableCell>
              <TableCell sx={{ width: '25%' }}>Электронная почта</TableCell>
              <TableCell sx={{ width: '16%' }}>Роль</TableCell>
              <TableCell sx={{ width: '13%' }}>Статус</TableCell>
              <TableCell sx={{ width: '14%' }}>Создан</TableCell>
              <TableCell align="right" sx={{ width: '14%' }}>Действия</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {loading ? (
              <TableRow><TableCell colSpan={6} align="center"><CircularProgress size={28} sx={{ my: 2 }} /></TableCell></TableRow>
            ) : accounts.length === 0 ? (
              <TableRow><TableCell colSpan={6} align="center">Учётные записи не найдены</TableCell></TableRow>
            ) : accounts.map(account => (
              <TableRow key={account.id} hover>
                <TableCell sx={{ overflowWrap: 'anywhere' }}>{account.fullName}{account.id === currentUser?.id && <Typography component="span" color="text.secondary"> (вы)</Typography>}</TableCell>
                <TableCell sx={{ overflowWrap: 'anywhere' }}>{account.email}</TableCell>
                <TableCell><Chip size="small" label={account.role === 'admin' ? 'Администратор' : 'Пользователь'} color={account.role === 'admin' ? 'primary' : 'default'} /></TableCell>
                <TableCell><Chip size="small" label={account.isActive ? 'Активна' : 'Отключена'} color={account.isActive ? 'success' : 'default'} variant={account.isActive ? 'filled' : 'outlined'} /></TableCell>
                <TableCell>{formatDate(account.createdAt)}</TableCell>
                <TableCell align="right" sx={{ whiteSpace: 'nowrap', px: 0.5 }}>
                  <Tooltip title="Изменить учётную запись"><IconButton aria-label={`Изменить ${account.email}`} size="small" onClick={() => openEdit(account)}><EditOutlined fontSize="small" /></IconButton></Tooltip>
                  <Tooltip title={account.id === currentUser?.id ? 'Нельзя удалить собственную учётную запись' : 'Удалить учётную запись'}><span><IconButton aria-label={`Удалить ${account.email}`} size="small" color="error" disabled={account.id === currentUser?.id} onClick={() => void deleteAccount(account)}><DeleteOutline fontSize="small" /></IconButton></span></Tooltip>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>

      <Dialog open={Boolean(editing) || creating} onClose={() => { if (!saving) { setEditing(null); setCreating(false); } }} fullWidth maxWidth="sm">
        <Box component="form" onSubmit={saveAccount}>
          <DialogTitle>{creating ? 'Создание учётной записи' : 'Изменение учётной записи'}</DialogTitle>
          <DialogContent>
            <Stack spacing={2} sx={{ pt: 1 }}>
              <TextField required label="Имя и фамилия" value={draft.fullName} onChange={event => setDraft({ ...draft, fullName: event.target.value })} inputProps={{ maxLength: 255 }} />
              <TextField required type="email" label="Электронная почта" value={draft.email} onChange={event => setDraft({ ...draft, email: event.target.value })} inputProps={{ maxLength: 255 }} />
              {!creating && <FormControl fullWidth>
                <InputLabel id="account-role-label">Роль</InputLabel>
                <Select labelId="account-role-label" label="Роль" value={draft.role} onChange={event => setDraft({ ...draft, role: event.target.value as AccountDraft['role'] })}>
                  <MenuItem value="user">Пользователь</MenuItem>
                  <MenuItem value="admin">Администратор</MenuItem>
                </Select>
              </FormControl>}
              {!creating && <Stack direction="row" alignItems="center" justifyContent="space-between">
                <Box><Typography>Учётная запись активна</Typography><Typography variant="caption" color="text.secondary">Отключённый пользователь не сможет войти.</Typography></Box>
                <Switch checked={draft.isActive} onChange={event => setDraft({ ...draft, isActive: event.target.checked })} inputProps={{ 'aria-label': 'Учётная запись активна' }} />
              </Stack>}
              <TextField required={creating} label={creating ? 'Пароль для аккаунта' : 'Новый пароль'} type="password" value={draft.password} onChange={event => setDraft({ ...draft, password: event.target.value })} helperText={creating ? 'Минимум 8 символов.' : 'Оставьте пустым, чтобы не менять пароль. Минимум 8 символов.'} inputProps={{ minLength: 8, maxLength: 72 }} />
            </Stack>
          </DialogContent>
          <DialogActions sx={{ px: 3, pb: 2 }}>
            <Button onClick={() => { setEditing(null); setCreating(false); }} disabled={saving}>Отмена</Button>
            <Button type="submit" variant="contained" disabled={saving || draft.fullName.trim().length < 2 || !draft.email.includes('@') || (creating ? draft.password.length < 8 : draft.password.length > 0 && draft.password.length < 8)}>{saving ? 'Сохранение…' : creating ? 'Создать аккаунт' : 'Сохранить'}</Button>
          </DialogActions>
        </Box>
      </Dialog>
    </Box>
  );
}
