import type { AdminClinicDetail } from '../../lib/admin-api';

export interface TeamTabProps {
  detail: AdminClinicDetail;
}

export function TeamTab({ detail }: TeamTabProps) {
  return (
    <section className="bg-light-surface border border-light-outline-variant rounded-xl overflow-hidden shadow-card">
      <table className="w-full text-left border-collapse">
        <thead>
          <tr className="border-b border-light-outline-variant bg-light-surface-container-low">
            <th className="py-gutter-md px-gutter-lg font-label text-label-sm text-light-on-surface-variant">
              Staff Member
            </th>
            <th className="py-gutter-md px-gutter-md font-label text-label-sm text-light-on-surface-variant">
              Role
            </th>
            <th className="py-gutter-md px-gutter-md font-label text-label-sm text-light-on-surface-variant">
              Status
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-light-outline-variant">
          {detail.members.map((m) => (
            <tr key={m.id}>
              <td className="py-gutter-md px-gutter-lg">
                <p className="font-label text-label-lg text-light-on-surface">{m.full_name}</p>
                <p className="font-mono text-mono-sm text-light-on-surface-variant">{m.email}</p>
              </td>
              <td className="py-gutter-md px-gutter-md font-body text-body-sm text-light-on-surface">
                {m.role}
              </td>
              <td className="py-gutter-md px-gutter-md">
                <span className="px-gutter-sm py-0.5 rounded-full bg-safety-green-bg text-on-safety-green-bg font-label text-label-sm">
                  {m.active ? 'Active' : 'Inactive'}
                </span>
              </td>
            </tr>
          ))}
          {detail.members.length === 0 && (
            <tr>
              <td
                colSpan={3}
                className="py-gutter-xl text-center font-body text-body-sm text-light-on-surface-variant"
              >
                No members linked yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );
}
