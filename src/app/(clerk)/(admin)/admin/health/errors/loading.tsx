import { OpsTabs } from "@/components/admin/admin-tabs";
import { AdminLoading } from "@/components/admin/loading-shells";

export default function AdminOpsErrorsLoading() {
  return (
    <AdminLoading
      title="Ops"
      subtitle="Reading what went wrong…"
      tabs={<OpsTabs />}
      blocks={[{ toolbar: true }, { panel: true, title: "Last 30 days", height: "h-64" }]}
    />
  );
}
