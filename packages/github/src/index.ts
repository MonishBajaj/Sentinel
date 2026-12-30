export { GitHubError } from "./api.ts";
export {
  checkConnection,
  finishRegistration,
  readApp,
  registration,
  type Connection,
} from "./app.ts";
export { openPullRequest, type PullRequest } from "./pull-request.ts";
export { parseRemote, readLocalRepo, type LocalRepo, type Repo } from "./repo.ts";
export type { Proposal } from "./text.ts";
