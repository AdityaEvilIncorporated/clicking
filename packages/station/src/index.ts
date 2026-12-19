// Main Station kernel (AGENTS.md A1.1). Docks plug into its six ports; the station never imports
// a dock directly. It receives the dock registry (docks/registry.*.ts) from the app.
//   server ports: '@clinic-os/station/server' (dock API mount, entitlement endpoint, outbox)
//   web ports:    '@clinic-os/station/web'    (dock-driven sidebar, routes and slots)
export const stationVersion = '0.1.0';
