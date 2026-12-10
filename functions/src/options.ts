// Settings shared by every Firestore trigger.
export const TRIGGER_OPTS = {
  region: 'us-central1',
  memory: '256MiB' as const,
  cpu: 'gcf_gen1' as const,
  maxInstances: 5,
  retry: true,
}
