/** Owns the atomic deletion boundary for project and episode production graphs. */
export interface ProductionLifecycleRepository {
  deleteEpisode(input: {
    accountId: string
    episodeId: string
    timestamp: string
  }): Promise<boolean>
  deleteProject(input: {
    accountId: string
    projectId: string
    timestamp: string
  }): Promise<boolean>
}
