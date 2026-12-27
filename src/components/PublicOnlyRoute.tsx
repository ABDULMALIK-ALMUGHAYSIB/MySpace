import { Navigate, Outlet } from "react-router-dom";
import { useAuth } from "@/context/AuthProvider";

export default function PublicOnlyRoute() {
  const { session, loading } = useAuth();

  if (loading) {
    return <div className="flex min-h-screen items-center justify-center bg-[var(--g-rail)]" />;
  }

  if (session) return <Navigate to="/" replace />;

  return <Outlet />;
}
