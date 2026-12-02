import TdoLogo from "../components/TdoLogo";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Sun, Moon } from "lucide-react";
import { useTheme } from "../context/ThemeContext";

interface Props {
  auth: {
    login: (email: string, password: string) => Promise<void>;
    signup: (email: string, name: string, password: string) => Promise<void>;
  };
}

export default function LoginPage({ auth }: Props) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const nav = useNavigate();
  const { theme, toggleTheme } = useTheme();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      if (mode === "signup") {
        await auth.signup(email, name, password);
      } else {
        await auth.login(email, password);
      }
      nav("/");
    } catch (err: any) {
      const timedOut = /timed out/i.test(String(err?.message || ""));
      setError(timedOut ? "Sign-in is taking too long. Try again in a moment." : (err.message || "Failed"));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-dark-bg flex items-center justify-center p-4 relative">
      <button
        onClick={toggleTheme}
        className="absolute top-4 right-4 p-2 rounded-lg text-dark-text3 hover:text-dark-text bg-dark-bg2 border border-dark-border transition-colors"
        title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
        aria-label="Toggle theme"
      >
        {theme === "dark" ? (
          <Sun size={18} className="text-amber-400" />
        ) : (
          <Moon size={18} className="text-indigo-600" />
        )}
      </button>

      <div className="w-full max-w-sm">
        {/* Logo */}
        <div className="flex items-center justify-center gap-2 mb-8">
          <TdoLogo size={40} />
          <div>
            <div className="text-lg font-bold text-dark-text">TDO OS</div>
            <div className="text-xs text-dark-text3">AI Operating System</div>
          </div>
        </div>

        <div className="card">
          <div className="flex gap-2 mb-6">
            <button
              onClick={() => setMode("login")}
              className={`flex-1 py-2 text-xs font-semibold rounded-lg transition-colors ${
                mode === "login" ? "auth-action-button bg-dark-accent text-white" : "bg-dark-bg3 text-dark-text3"
              }`}
            >
              Login
            </button>
            <button
              onClick={() => setMode("signup")}
              className={`flex-1 py-2 text-xs font-semibold rounded-lg transition-colors ${
                mode === "signup" ? "auth-action-button bg-dark-accent text-white" : "bg-dark-bg3 text-dark-text3"
              }`}
            >
              Sign Up
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-3">
            <input
              type="email" placeholder="Email" value={email}
              onChange={e => setEmail(e.target.value)} required
              className="input-field w-full py-2.5"
            />
            {mode === "signup" && (
              <input
                type="text" placeholder="Name" value={name}
                onChange={e => setName(e.target.value)} required
                className="input-field w-full py-2.5"
              />
            )}
            <input
              type="password" placeholder="Password" value={password}
              onChange={e => setPassword(e.target.value)} required
              className="input-field w-full py-2.5"
            />
            {error && <p className="text-red-400 text-xs">{error}</p>}
            <button type="submit" disabled={loading}
              className="auth-action-button btn-primary w-full justify-center py-2.5 text-sm"
            >
              {loading ? "..." : mode === "login" ? "Login" : "Create Account"}
            </button>
          </form>

          {mode === "signup" && (
            <p className="text-[10px] text-dark-text3 mt-3 text-center">
              First account automatically gets admin privileges
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
