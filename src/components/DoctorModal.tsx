import React, { useEffect, useMemo, useState } from "react";
import {
  IconAlertTriangle,
  IconCircleCheck,
  IconCircleX,
  IconInfoCircle,
  IconRefresh,
  IconSettings,
} from "@tabler/icons-react";
import { ModalShell } from "./ModalShell";
import { useApp } from "../state/store";
import type { DoctorCheck, DoctorReport } from "../types";

const STATUS_ICON: Record<DoctorCheck["status"], React.ReactNode> = {
  ok: <IconCircleCheck size={16} className="doctor-icon ok" />,
  warn: <IconAlertTriangle size={16} className="doctor-icon warn" />,
  error: <IconCircleX size={16} className="doctor-icon error" />,
  info: <IconInfoCircle size={16} className="doctor-icon info" />,
};

export function DoctorModal() {
  const setModal = useApp((s) => s.setModal);
  const pushModal = useApp((s) => s.pushModal);
  const cwd = useApp((s) => s.cwd);
  const appInfo = useApp((s) => s.appInfo);
  const [report, setReport] = useState<DoctorReport | null>(null);
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(false);
  const [live, setLive] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (liveCheck: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const result = await window.piDesktop.doctor.run({ cwd, live: liveCheck });
      setReport(result.report);
      setText(result.text);
      setLive(liveCheck);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void run(false);
  }, [cwd]);

  const grouped = useMemo(() => {
    if (!report) return [] as Array<[string, DoctorCheck[]]>;
    const map = new Map<string, DoctorCheck[]>();
    for (const check of report.checks) {
      const list = map.get(check.group) || [];
      list.push(check);
      map.set(check.group, list);
    }
    return Array.from(map.entries());
  }, [report]);

  const openAction = (check: DoctorCheck) => {
    if (check.action === "providers") {
      pushModal({ kind: "providers" });
    } else if (check.action === "settings") {
      pushModal({ kind: "settings" });
    } else if (check.action === "agentDir") {
      void window.piDesktop.openPath(report?.agentDir || appInfo?.agentDir || "");
    } else if (check.action === "sessions") {
      void window.piDesktop.openPath(appInfo?.sessionRoot || "");
    } else if (check.action === "logs") {
      void window.piDesktop.openPath(appInfo?.userData || "");
    }
  };

  const copyReport = async () => {
    if (!text) return;
    await navigator.clipboard?.writeText(text);
  };

  return (
    <ModalShell
      title="Doctor"
      subtitle={report ? `Pi Nook ${report.version} · ${report.platform} · ${report.summary.error} error · ${report.summary.warn} warning` : "Health checks for runtime, config and providers"}
      size="large"
      onClose={() => setModal(null)}
    >
      <div className="doctor-body">
        <div className="doctor-toolbar">
          <div className="doctor-summary">
            {report ? (
              <>
                <span className="badge badge-success">{report.summary.ok} ok</span>
                {report.summary.warn > 0 && <span className="badge badge-warning">{report.summary.warn} warn</span>}
                {report.summary.error > 0 && <span className="badge badge-error">{report.summary.error} error</span>}
                {report.summary.info > 0 && <span className="badge">{report.summary.info} info</span>}
              </>
            ) : (
              <span className="doctor-muted">Running checks…</span>
            )}
          </div>
          <div className="doctor-actions">
            <button className="btn btn-ghost btn-small" onClick={() => void run(false)} disabled={loading}>
              <IconRefresh size={14} /> {loading && !live ? "Checking…" : "Refresh"}
            </button>
            <button className="btn btn-ghost btn-small" onClick={() => void run(true)} disabled={loading}>
              {loading && live ? "Pinging…" : "Run live check"}
            </button>
            <button className="btn btn-ghost btn-small" onClick={() => void copyReport()} disabled={!text}>
              Copy report
            </button>
          </div>
        </div>

        {error && <div className="provider-error" role="alert"><IconAlertTriangle size={14} /> {error}</div>}

        <div className="modal-scroll doctor-scroll">
          {grouped.map(([group, checks]) => (
            <section key={group} className="doctor-group">
              <div className="doctor-group-title">{group}</div>
              {checks.map((check) => (
                <div key={check.id} className={`doctor-row status-${check.status}`} data-check={check.id}>
                  <div className="doctor-row-icon">{STATUS_ICON[check.status]}</div>
                  <div className="doctor-row-main">
                    <div className="doctor-row-label">{check.label}</div>
                    <div className="doctor-row-detail">{check.detail}</div>
                    {check.hint && <div className="doctor-row-hint">{check.hint}</div>}
                  </div>
                  {check.action && (
                    <div className="doctor-row-action">
                      <button className="btn btn-ghost btn-small" onClick={() => openAction(check)}>
                        {check.action === "providers" ? (
                          <><IconSettings size={13} /> Providers</>
                        ) : check.action === "settings" ? (
                          <><IconSettings size={13} /> Settings</>
                        ) : (
                          "Open"
                        )}
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </section>
          ))}
          {!report && !loading && <div className="modal-empty">No checks returned.</div>}
        </div>
        <div className="doctor-footer">
          <span className="doctor-muted">Secrets are masked and redacted in the report. Network checks run only with “Run live check”.</span>
        </div>
      </div>
    </ModalShell>
  );
}
