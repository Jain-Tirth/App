import { useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { LoginPage } from './pages/LoginPage';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage';
import { ResetPasswordPage } from './pages/ResetPasswordPage';
import { PASSWORD_CHANGED_NOTICE } from './errors/messages';
import { Dashboard } from './pages/Dashboard';
import { ReviewPage } from './pages/ReviewPage';
import { InterestCooldownPage } from './pages/InterestCooldownPage';

export default function App() {
  const [token, setToken] = useState<string | null>(
    localStorage.getItem('admin_access_token'),
  );
  const [adminName, setAdminName] = useState<string>(
    localStorage.getItem('admin_name') ?? '',
  );

  const [loginNotice, setLoginNotice] = useState<string | null>(null);

  function handleLogin(nextToken: string, nextAdminName: string) {
    setLoginNotice(null);
    localStorage.setItem('admin_access_token', nextToken);
    localStorage.setItem('admin_name', nextAdminName);
    setToken(nextToken);
    setAdminName(nextAdminName);
  }

  function handleLogout() {
    localStorage.removeItem('admin_access_token');
    localStorage.removeItem('admin_name');
    setToken(null);
    setAdminName('');
  }

  // A reset ends every session, so this device must not keep a token the server has killed.
  function handlePasswordReset() {
    handleLogout();
    setLoginNotice(PASSWORD_CHANGED_NOTICE);
  }

  return (
    <Routes>
      <Route
        path="/login"
        element={
          token ? (
            <Navigate to="/" replace />
          ) : (
            <LoginPage onLogin={handleLogin} notice={loginNotice} />
          )
        }
      />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage onReset={handlePasswordReset} />} />
      <Route
        path="/"
        element={
          token ? (
            <Dashboard token={token} adminName={adminName} onLogout={handleLogout} />
          ) : (
            <Navigate to="/login" replace />
          )
        }
      />
      <Route
        path="/interest-cooldown"
        element={token ? <InterestCooldownPage token={token} /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/profiles"
        element={token ? <ReviewPage token={token} /> : <Navigate to="/login" replace />}
      />
      <Route
        path="/profiles/:userId"
        element={token ? <ReviewPage token={token} /> : <Navigate to="/login" replace />}
      />
    </Routes>
  );
}
