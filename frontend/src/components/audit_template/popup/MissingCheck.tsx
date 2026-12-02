import { WorkPopup } from "../../task_management/popup/WorkPopup";

export function MissingCheck({ onClose }: { onClose: () => void }) {
  return (
    <WorkPopup ariaLabel="Check not found" onClose={onClose} crumbs={<span>Audit</span>} kind={null} title={<h2 className="tm-ttl">Check not found</h2>}
      tabs={[]} activeTab="" onTab={() => undefined}>
      <div className="tm-empty">This check was deleted or the link is wrong. <button type="button" className="tm-link" onClick={onClose}>Back to Audit</button></div>
    </WorkPopup>
  );
}
