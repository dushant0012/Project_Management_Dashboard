import { useLayoutEffect } from "react";
import { useDispatch } from "react-redux";
import { setTaskDataSource, taskManagementApi } from "../../store/taskManagementApi";
import { createDemoServer, type TemplateApi } from "./demo/server";

/** The template's own load and save calls, straight to the server with the login token. Never throws. */
const api: TemplateApi = async ({ url, method = "GET", body, params }) => {
  const token = localStorage.getItem("tdo_token");
  const query = params ? `?${new URLSearchParams(params as Record<string, string>)}` : "";
  try {
    const res = await fetch(`/api/${url}${query}`, {
      method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 401 && !window.location.pathname.includes("/login")) { // as the real API does
      localStorage.removeItem("tdo_token");
      localStorage.removeItem("tdo_user");
      window.location.href = "/login";
    }
    const data = await res.json().catch(() => null);
    return res.ok ? { data } : { error: { status: res.status, data } };
  } catch (error) {
    return { error: { status: "FETCH_ERROR", error: String(error) } };
  }
};

/**
 * While the Task Template is open, Task Management's components read the saved
 * template board instead of Task Management's. A layout effect, so the switch is
 * made before the page sends its first request; the cache is cleared on the way
 * in and out, so template and Task Management tasks never share it.
 */
export function useDemoBoard() {
  const dispatch = useDispatch();
  useLayoutEffect(() => {
    setTaskDataSource(createDemoServer(api));
    dispatch(taskManagementApi.util.resetApiState());
    return () => {
      setTaskDataSource(null);
      dispatch(taskManagementApi.util.resetApiState());
    };
  }, [dispatch]);
}
