import React, { useEffect, useRef } from "react";
import { api } from "../../lib/api";
import { loadPersistedExecutions, clearExecution } from "./executionStore";
import { showNotification } from "../GlobalNotifications";

export default function ViktorBackgroundPoller() {
  const pollingRef = useRef(false);

  useEffect(() => {
    const checkActiveExecutions = async () => {
      if (pollingRef.current) return;
      pollingRef.current = true;

      try {
        const executions = loadPersistedExecutions();
        const activeRows = Object.keys(executions).map(Number);

        if (activeRows.length === 0) return;

        // For each active row, we check its status in Process Logs.
        // To be gentle on the backend, we fetch them sequentially.
        for (const row of activeRows) {
          const exec = executions[row];
          if (!exec || exec.phase !== "running") continue;

          try {
            const response = await api.templateSheet.getProcessLog({
              dashboard_row: row,
              request_input: exec.input,
              exclude_run_ids: exec.excludedRunIds,
            });

            if (!response || !response.current_status) continue;

            const status = response.current_status.trim().toLowerCase();
            const isComplete = ["complete", "completed"].includes(status);
            const isFailed = ["failed", "error", "blocked", "cancelled", "canceled"].includes(status);

            if (isComplete || isFailed) {
              // Task finished!
              showNotification(
                isComplete ? "Viktor Task Completed" : "Viktor Task Failed",
                isComplete 
                  ? `Task on row ${row} completed successfully.` 
                  : `Task on row ${row} failed: ${response.message || status}`,
                isComplete ? "success" : "error"
              );
              
              clearExecution(row);
            }
          } catch (error) {
            // Ignore temporary network errors during background polling
          }
        }
      } finally {
        pollingRef.current = false;
      }
    };

    const intervalId = setInterval(checkActiveExecutions, 5000);
    // Initial check
    checkActiveExecutions();

    return () => clearInterval(intervalId);
  }, []);

  return null;
}
