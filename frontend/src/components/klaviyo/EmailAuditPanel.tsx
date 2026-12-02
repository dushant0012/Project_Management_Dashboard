import { useMemo } from "react";

import HealthHub from "../ops_health/HealthHub";
import type { HubModel } from "../ops_health/HealthHub";
import { useHubExtras } from "../ops_health/hubExtras";
import HealthSkeleton from "../ops_health/HealthSkeleton";
import { useSignals } from "../task_template/views/signals";
import type { DetailRow } from "./MessageDetailModal";
import {
  EMAIL_SOURCES, checksInSourceColumns, collapseSharedChecks, emailSourceOf, fanOutShared, mergeSourceBoards, routeSignals, routeSubtasks, sourceBoardModel,
} from "./emailAuditModel";

/**
 * Email → Message Performance Log → Audit: one board per source (TDO, WDO, KOS, IM, Klaviyo) with that source's
 * messages as cards in its store column. Audit Template checks show in their status column (Error, Warning, Passed, Not checked)
 * or list column, and a status column appears only while it holds a check, as on the other Audit Template children.
 * Checks added on a source board stay local to it. The Source filter "All" merges every source into one board.
 */

const noop = () => undefined;

export default function EmailAuditPanel({ source, rows, onOpenMessage }: { source: string; rows: DetailRow[]; onOpenMessage?: (row: DetailRow) => void }) {
  // One fixed call per source, in EMAIL_SOURCES order, so the hooks never change between renders.
  const tdo = useHubExtras("email-tdo");
  const wdo = useHubExtras("email-wdo");
  const kos = useHubExtras("email-kos");
  const im = useHubExtras("email-im");
  const klaviyo = useHubExtras("email-klaviyo");
  const extras = [tdo, wdo, kos, im, klaviyo];
  const sigTdo = useSignals("ops_health:email_tdo");
  const sigWdo = useSignals("ops_health:email_wdo");
  const sigKos = useSignals("ops_health:email_kos");
  const sigIm = useSignals("ops_health:email_im");
  const sigKlaviyo = useSignals("ops_health:email_klaviyo");
  const stores = [sigTdo, sigWdo, sigKos, sigIm, sigKlaviyo];

  const picked = emailSourceOf(source);
  const pickedIndex = picked ? EMAIL_SOURCES.findIndex(s => s.key === picked) : -1;

  // Each source's message board; sourceBoardModel wires a card click to the existing message popup.
  const bases = useMemo<HubModel[]>(() => EMAIL_SOURCES.map(s => sourceBoardModel(s.key, rows, onOpenMessage)), [rows, onOpenMessage]);
  const boards = useMemo(() => EMAIL_SOURCES.map((s, i) => ({ key: s.key, label: s.label, model: extras[i].apply(bases[i])! })), [bases, tdo.apply, wdo.apply, kos.apply, im.apply, klaviyo.apply]);
  const mergedRaw = useMemo(() => mergeSourceBoards(boards), [boards]);
  // "All" shows one card per shared check; its actions run on every store's copy.
  const shared = useMemo(() => collapseSharedChecks(mergedRaw.model), [mergedRaw]);
  const merged = useMemo(() => ({ ...mergedRaw, model: shared.model }), [mergedRaw, shared]);
  // Wrapped once per source so "+" on a store column makes a check and identities stay stable.
  const wrapped = useMemo(() => ({
    tdo: checksInSourceColumns(tdo.subtasks), wdo: checksInSourceColumns(wdo.subtasks), kos: checksInSourceColumns(kos.subtasks),
    im: checksInSourceColumns(im.subtasks), klaviyo: checksInSourceColumns(klaviyo.subtasks),
  }), [tdo.subtasks, wdo.subtasks, kos.subtasks, im.subtasks, klaviyo.subtasks]);
  const allSubtasks = useMemo(() => fanOutShared(routeSubtasks(merged.owner, wrapped, merged.columnOwner), shared.members), [merged.owner, merged.columnOwner, wrapped, shared]);
  const allSignals = useMemo(() => routeSignals(merged.owner, { tdo: sigTdo, wdo: sigWdo, kos: sigKos, im: sigIm, klaviyo: sigKlaviyo }), [merged.owner, sigTdo, sigWdo, sigKos, sigIm, sigKlaviyo]);

  const needed = pickedIndex >= 0 ? [extras[pickedIndex]] : extras;
  const failed = needed.some(e => e.failed);
  // Saved checks and notes unavailable: show the messages alone (no saved extras applied), read-only, with a notice.
  const unapplied = useMemo(() => {
    if (!failed) return null;
    return pickedIndex >= 0 ? bases[pickedIndex] : mergeSourceBoards(EMAIL_SOURCES.map((s, i) => ({ key: s.key, label: s.label, model: bases[i] }))).model;
  }, [failed, pickedIndex, bases]);
  const warning = failed ? "Couldn't load the saved checks and notes. Showing messages only." : null;
  const title = "Message Performance Log";
  // Never hand HealthHub no store (it would poll a scope of its own); when saved data failed, keep the store but read-only.
  const readOnly = useMemo(() => new WeakMap<object, typeof allSignals>(), []);
  const shown = (store: typeof allSignals) => {
    if (!failed) return store;
    if (!readOnly.has(store)) readOnly.set(store, { ...store, canEdit: false });
    return readOnly.get(store)!;
  };

  if (pickedIndex >= 0) {
    const page = EMAIL_SOURCES[pickedIndex].page;
    const subtasks = wrapped[EMAIL_SOURCES[pickedIndex].key];
    if (!failed && !subtasks) return <HealthSkeleton name="Email checks" />;
    return (
      <HealthHub key={page} kind={page} title={title} model={failed ? unapplied! : boards[pickedIndex].model} sheet={{ name: "" }} fetchedAt={null} tagLabel="Source"
        refreshing={false} onRefresh={noop} embedded bare viewKey="email-messages" warning={warning}
        subtasks={failed ? undefined : subtasks} signals={shown(stores[pickedIndex])} />
    );
  }

  if (!failed && !allSubtasks) return <HealthSkeleton name="Email checks" />;
  return (
    <HealthHub key="email-all" kind="email-all" title={title} model={failed ? unapplied! : merged.model} sheet={{ name: "" }} fetchedAt={null} tagLabel="Source"
      refreshing={false} onRefresh={noop} embedded bare viewKey="email-messages" warning={warning}
      subtasks={failed ? undefined : allSubtasks} signals={shown(allSignals)} sameBoard={(a, b) => a.tag === b.tag} />
  );
}
