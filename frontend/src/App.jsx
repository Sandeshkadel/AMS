import { lazy } from 'react';
import { Navigate, Routes, Route } from 'react-router-dom';
import DashboardLayout from './components/layout/DashboardLayout';
import { LoadingScreen } from './components/ui/Spinner';
import { useAuth } from './context/AuthContext';
import { DateSystemProvider } from './context/DateSystemContext';
import Login from './pages/Login';

const Dashboard = lazy(() => import('./pages/Dashboard'));
const Departments = lazy(() => import('./pages/Departments'));
const Employees = lazy(() => import('./pages/Employees'));
const Attendance = lazy(() => import('./pages/Attendance'));
const Holidays = lazy(() => import('./pages/Holidays'));
const Leaves = lazy(() => import('./pages/Leaves'));
const Devices = lazy(() => import('./pages/Devices'));
const DeviceDataTransfer = lazy(() => import('./pages/DeviceDataTransfer'));
const MonthlySummary = lazy(() => import('./pages/MonthlySummary'));
const Punctuality = lazy(() => import('./pages/Punctuality'));
const Settings = lazy(() => import('./pages/Settings'));

function AuthenticatedRoutes() {
  return (
    <DateSystemProvider>
      <Routes>
        <Route element={<DashboardLayout />}>
          <Route path="/" element={<Dashboard />} />
          <Route path="/departments" element={<Departments />} />
          <Route path="/employees" element={<Employees />} />
          <Route path="/attendance" element={<Attendance />} />
          <Route path="/monthly-summary" element={<MonthlySummary />} />
          <Route path="/punctuality" element={<Punctuality />} />
          <Route path="/holidays" element={<Holidays />} />
          <Route path="/leaves" element={<Leaves />} />
          <Route path="/devices" element={<Devices />} />
          <Route path="/devices/:deviceId" element={<Devices />} />
          <Route path="/device-data-transfer" element={<DeviceDataTransfer />} />
          <Route path="/settings" element={<Settings />} />
          {/* The login page is rendered outside Routes. Once authenticated,
              redirect unknown paths (including /login) to the dashboard. */}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </DateSystemProvider>
  );
}

export default function App() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-slate-50">
        <LoadingScreen message="Checking session..." />
      </div>
    );
  }

  if (!user) return <Login />;
  return <AuthenticatedRoutes />;
}
