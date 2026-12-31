// The public entry point of the session controller (D01): the factory and the contract that every other module
// imports. The capabilities themselves live in ./session/.

export { createSessionController } from './session/controller'
export { sessionModelProblem } from './session/model'
export type { OpencodeModelResult } from './session/model'
export type { SessionController, SessionControllerDeps } from './session/types'