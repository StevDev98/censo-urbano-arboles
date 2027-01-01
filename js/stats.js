import { LIMITS } from './config.js';

// Resumen local del aporte del usuario. No cuenta fotos pendientes ni posibles
// duplicados como árboles registrados. Separa las ubicaciones precisas de las
// aproximadas para no inflar la calidad del dato.
export function summarizeReports(reports = []) {
  const summary = {
    totalReports: 0,
    trees: 0,
    verified: 0,
    approximate: 0,
    pending: 0,
    duplicates: 0,
    unsent: 0,
  };

  for (const report of reports) {
    if (!report) continue;
    summary.totalReports += 1;

    if (report.status === 'pending_gps') {
      summary.pending += 1;
    } else if (report.status === 'synced' && report.remote_status === 'duplicate_candidate') {
      summary.duplicates += 1;
    } else if (['queued', 'uploading', 'failed'].includes(report.status)) {
      summary.unsent += 1;
    }

    const syncedActive =
      report.status === 'synced' &&
      report.remote_status !== 'duplicate_candidate' &&
      report.remote_status !== 'rejected';
    const active = report.status === 'active' || syncedActive;
    if (!active || !Number.isFinite(report.lat) || !Number.isFinite(report.lon)) continue;

    summary.trees += 1;
    const age = Number.isFinite(report.gps_age_ms) ? report.gps_age_ms : 0;
    const preciseGps =
      report.location_source === 'gps' &&
      Number.isFinite(report.accuracy) &&
      report.accuracy <= LIMITS.maxAccuracyM &&
      age <= LIMITS.maxFixAgeMs;
    if (preciseGps) summary.verified += 1;
    else summary.approximate += 1;
  }

  return summary;
}
