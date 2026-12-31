// App startup (D31): the startup body of the main process — the store, the services, the IPC handlers,
// the tray and the shutdown, in the order the app needs them.
import { StartupContext } from './context'
import { createStoreWiring } from './store'
import { createServiceWiring } from './services'
import { createAttentionWiring } from './attention'
import { createControllerWiring } from './controller'
import { createJarvisWiringModule } from './jarvis'
import { createCodeWiringModule } from './code'
import { createMainWindowWiring } from './mainWindow'
import { registerStartupIpc } from './ipc'
import { attachStartupTray } from './tray'
import { preparePlatform } from './platform'

export interface StartupOptions {
  /** The preload script, resolved next to the built main entry (out/main/index.js). */
  readonly preloadPath: string
}

/** Builds the app: every service, the IPC handlers, the tray and the shutdown sequence. */
export async function startApp(options: StartupOptions): Promise<void> {
  preparePlatform()
  const ctx = new StartupContext()
  ctx.preloadPath = options.preloadPath
  const storeReady = await createStoreWiring(ctx)
  // The store could not be read: the user was told and the app is quitting.
  if (!storeReady) return
  createServiceWiring(ctx)
  createAttentionWiring(ctx)
  createControllerWiring(ctx)
  createJarvisWiringModule(ctx)
  await createCodeWiringModule(ctx)
  createMainWindowWiring(ctx)
  await registerStartupIpc(ctx)
  attachStartupTray(ctx)
}
