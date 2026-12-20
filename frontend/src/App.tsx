import { lazy, Suspense } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import CssBaseline from '@mui/material/CssBaseline';
import Layout from './components/Layout';
import { useAuthStore } from './store/authStore';

const LoginPage = lazy(() => import('./pages/LoginPage'));
const RegisterPage = lazy(() => import('./pages/RegisterPage'));
const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const ImportPage = lazy(() => import('./pages/ImportPage'));
const ImportHistoryPage = lazy(() => import('./pages/ImportHistoryPage'));
const RfmAnalysisPage = lazy(() => import('./pages/RfmAnalysisPage'));
const VisualizationPage = lazy(() => import('./pages/VisualizationPage'));
const SegmentsPage = lazy(() => import('./pages/SegmentsPage'));
const ExportPage = lazy(() => import('./pages/ExportPage'));
const AnalysisHistoryPage = lazy(() => import('./pages/AnalysisHistoryPage'));
const AnalysisComparisonPage = lazy(() => import('./pages/AnalysisComparisonPage'));
const AnalysisResultPage = lazy(() => import('./pages/AnalysisResultPage'));
const AdminUsersPage = lazy(() => import('./pages/AdminUsersPage'));
const AdminAuditPage = lazy(() => import('./pages/AdminAuditPage'));

const theme = createTheme({
  palette: {
    primary: {
      main: '#087f75',
      light: '#ccfbf1',
      dark: '#115e59',
      contrastText: '#ffffff',
    },
    secondary: {
      main: '#52627a',
      light: '#e2e8f0',
      dark: '#334155',
      contrastText: '#ffffff',
    },
    divider: '#e0e6ea',
    background: {
      default: '#f4f6f8',
      paper: '#ffffff',
    },
    text: {
      primary: '#18212e',
      secondary: '#64748b',
    },
    success: {
      main: '#10b981',
    },
    warning: {
      main: '#f59e0b',
    },
    error: {
      main: '#ef4444',
    },
  },
  typography: {
    fontFamily: '"Inter", "Segoe UI", "Roboto", "Helvetica", "Arial", sans-serif',
    h1: {
      fontWeight: 700,
      fontSize: '2.25rem',
    },
    h2: {
      fontWeight: 600,
      fontSize: '2rem',
    },
    h3: {
      fontWeight: 600,
      fontSize: '1.75rem',
    },
    h4: {
      fontWeight: 600,
      fontSize: '1.5rem',
    },
    h5: {
      fontWeight: 500,
      fontSize: '1.25rem',
    },
    h6: {
      fontWeight: 500,
      fontSize: '1rem',
    },
    button: {
      textTransform: 'none',
      fontWeight: 600,
    },
  },
  shape: {
    borderRadius: 12,
  },
  components: {
    MuiCard: {
      styleOverrides: {
        root: {
          border: '1px solid #e7edf3',
          boxShadow: '0 2px 8px rgba(23, 43, 77, 0.04)',
          borderRadius: 16,
          transition: 'box-shadow 0.2s ease, border-color 0.2s ease',
          '&:hover': { boxShadow: '0 8px 24px rgba(23, 43, 77, 0.08)', borderColor: '#d7e2eb' },
          '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
        },
      },
    },
    MuiButton: {
      styleOverrides: {
        root: {
          borderRadius: 10,
          padding: '9px 18px',
          boxShadow: 'none',
          transition: 'background-color 0.2s ease, box-shadow 0.2s ease',
          '&:hover': { boxShadow: '0 4px 10px rgba(15, 118, 110, 0.16)' },
          '@media (prefers-reduced-motion: reduce)': {
            transition: 'none',
            '&:hover': { transform: 'none' },
          },
        },
      },
    },
    MuiTextField: {
      styleOverrides: {
        root: {
          '& .MuiOutlinedInput-root': {
            borderRadius: 9,
          },
        },
      },
    },
    MuiPaper: { styleOverrides: { root: { backgroundImage: 'none' } } },
    MuiAppBar: { styleOverrides: { root: { backgroundImage: 'none' } } },
    MuiTableCell: { styleOverrides: { head: { backgroundColor: '#f7f9fb', color: '#52627a', fontWeight: 700 } } },
  },
});

function App() {
  const { isAuthenticated, user } = useAuthStore();

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <Router>
        <Suspense fallback={<div role="status" style={{ padding: 24 }}>Загрузка страницы…</div>}>
          <Routes>
            <Route path="/login" element={!isAuthenticated ? <LoginPage /> : <Navigate to="/dashboard" />} />
            <Route path="/register" element={!isAuthenticated ? <RegisterPage /> : <Navigate to="/dashboard" />} />
            <Route path="/" element={isAuthenticated ? <Layout /> : <Navigate to="/login" />}>
              <Route index element={<Navigate to="/dashboard" />} />
              <Route path="dashboard" element={<DashboardPage />} />
              <Route path="import" element={<ImportPage />} />
              <Route path="import/history" element={<ImportHistoryPage />} />
              <Route path="rfm-analysis" element={<RfmAnalysisPage />} />
              <Route path="analysis-history" element={<AnalysisHistoryPage />} />
              <Route path="analysis-history/compare" element={<AnalysisComparisonPage />} />
              <Route path="analyses/:configId" element={<AnalysisResultPage />} />
              <Route path="visualization" element={<VisualizationPage />} />
              <Route path="segments" element={<SegmentsPage />} />
              <Route path="export" element={<ExportPage />} />
              <Route path="admin/users" element={user?.role === 'admin' ? <AdminUsersPage /> : <Navigate to="/dashboard" replace />} />
              <Route path="admin/audit" element={user?.role === 'admin' ? <AdminAuditPage /> : <Navigate to="/dashboard" replace />} />
            </Route>
          </Routes>
        </Suspense>
      </Router>
    </ThemeProvider>
  );
}

export default App;
