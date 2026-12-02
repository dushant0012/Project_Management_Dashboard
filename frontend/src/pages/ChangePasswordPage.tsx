import { useState } from "react";
import { api } from "../lib/api";

export default function ChangePasswordPage() {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");

    if (!currentPassword || !newPassword || !confirmPassword) {
      setError("All fields are required");
      return;
    }

    if (newPassword !== confirmPassword) {
      setError("New passwords do not match");
      return;
    }

    if (newPassword.length < 6) {
      setError("Password must be at least 6 characters");
      return;
    }

    setLoading(true);
    try {
      await api.auth.changePassword({
        current_password: currentPassword,
        new_password: newPassword,
      });
      const storedUser = localStorage.getItem("tdo_user");
      if (storedUser) {
        const user = JSON.parse(storedUser);
        localStorage.setItem("tdo_user", JSON.stringify({ ...user, must_change_password: false }));
      }

      setSuccess(true);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");

      setTimeout(() => {
        window.location.assign("/work-orders");
      }, 2000);
    } catch (err: any) {
      setError(err.response?.data?.detail || "Failed to change password");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-dark-bg flex items-center justify-center p-4">
      <div className="bg-dark-card rounded-lg shadow-lg p-8 max-w-md w-full border border-dark-border">
        <div className="text-center mb-6">
          <h1 className="text-2xl font-bold text-dark-text mb-2">
            Change Password
          </h1>
          <p className="text-dark-text3 text-sm">
            Please set a new password for your account
          </p>
        </div>

        {success ? (
          <div className="bg-green-900/30 border border-green-700 rounded p-4 mb-6">
            <p className="text-green-100 text-sm">
              ✅ Password changed successfully! Redirecting...
            </p>
          </div>
        ) : null}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-dark-text mb-1">
              Current Password
            </label>
            <input
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="w-full px-3 py-2 bg-dark-bg border border-dark-border rounded text-dark-text text-sm focus:outline-none focus:border-dark-accent"
              disabled={loading || success}
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-dark-text mb-1">
              New Password
            </label>
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full px-3 py-2 bg-dark-bg border border-dark-border rounded text-dark-text text-sm focus:outline-none focus:border-dark-accent"
              disabled={loading || success}
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-dark-text mb-1">
              Confirm Password
            </label>
            <input
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="w-full px-3 py-2 bg-dark-bg border border-dark-border rounded text-dark-text text-sm focus:outline-none focus:border-dark-accent"
              disabled={loading || success}
            />
          </div>

          {error && (
            <div className="bg-red-900/30 border border-red-700 rounded p-3">
              <p className="text-red-100 text-xs">{error}</p>
            </div>
          )}

          <button
            type="submit"
            disabled={loading || success}
            className="w-full py-2 px-4 bg-dark-accent text-dark-bg font-medium rounded hover:bg-dark-accent/90 transition disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {loading ? "Changing..." : success ? "Changed!" : "Change Password"}
          </button>
        </form>
      </div>
    </div>
  );
}
