/** Whether the operator blocked a folder for agents, as the file says now. */
import * as os from 'node:os'
import { readUserProjects } from '../user-projects'
import { isFolderDenied } from './permission-core'
import { realPathLookup } from './real-paths'

/** Judged on real paths, so a link to a blocked folder is blocked too. */
export async function isBlockedForAgents(folder: string): Promise<boolean> {
  const { projects } = await readUserProjects()
  const denied = projects.filter((p) => p.agentDenied === true).map((p) => p.path)
  const home = os.homedir()
  const real = await realPathLookup([folder, ...denied], home)
  return isFolderDenied(real(folder), denied.map(real), home)
}
