import { _electron as electron, type Page } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from '../../../helpers/tmp'
import { buildElectronEnv } from './launch-env'

export interface PlainBrowser {
  page: Page
  close: () => Promise<void>
}

/** A browser that has never heard of Harnu, showing `url` in `width` by `height` CSS pixels. */
export async function plainBrowser(
  url: string,
  { width, height }: { width: number; height: number },
  switches: string[] = []
): Promise<PlainBrowser> {
  const userData = mkdtempSync(join(realTmpdir(), 'harnu-ci-plain-'))
  const app = await electron.launch({
    args: [
      join(__dirname, 'plain-browser-main.cjs'),
      `--user-data-dir=${userData}`,
      '--no-sandbox',
      '--disable-gpu',
      '--force-device-scale-factor=1',
      ...switches
    ],
    env: buildElectronEnv(process.env, { HOME: userData })
  })
  const page = await app.firstWindow()
  await app.evaluate(
    ({ BrowserWindow }, size) =>
      BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height),
    { width: Math.ceil(width), height: Math.ceil(height) }
  )
  await page.goto(url)
  return {
    page,
    close: async () => {
      await app.close()
      rmSync(userData, { recursive: true, force: true })
    }
  }
}
