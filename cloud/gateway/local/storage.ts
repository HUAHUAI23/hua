/** Buckets of the local object storage. No running service opens one yet, so only the smoke test uses them. */
export const bucketNames = ['staging', 'release', 'temporary'] as const

/** @returns Connection settings of the local object storage. */
export function storageSettings() {
  const { LOCAL_S3_ENDPOINT: endpoint, LOCAL_S3_ACCESS_KEY: accessKeyId, LOCAL_S3_SECRET_KEY: secretAccessKey } = process.env
  if (!endpoint || !accessKeyId || !secretAccessKey) throw new Error('LOCAL_S3_* settings are required')
  return { endpoint, accessKeyId, secretAccessKey, region: 'us-east-1' }
}
