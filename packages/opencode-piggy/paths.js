// @ts-check
/** 插件队列与官方游戏发现目录各自独立。 */
import { lstat, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'

const MAX_DISCOVERY_META_BYTES = 4096

/** @typedef {{platform?:string,env?:NodeJS.ProcessEnv,home?:string}} PlatformOptions */
/** @typedef {{directory:string}|{userData:string[],markers?:string[]}} GameDiscovery */

/** 规范化绝对路径，并在 Windows 上剥离 Rust canonicalize 产生的 \\?\ 扩展前缀。
 * @param {unknown} value
 * @param {string} [platform]
 * @returns {string | undefined}
 */
export function normalizeAbsolutePath(value, platform = process.platform) {
  if (typeof value !== 'string') return undefined
  let candidate = value.trim()
  if (!candidate || candidate.includes('\0')) return undefined
  if (platform === 'win32') {
    if (/^\\\\\?\\UNC\\/i.test(candidate)) {
      candidate = `\\\\${candidate.slice(8)}`
    } else if (/^\\\\\?\\[A-Za-z]:[\\/]/.test(candidate)) {
      candidate = candidate.slice(4)
    } else if (/^\\\\[?.]\\/.test(candidate)) {
      return undefined
    }
  }
  if (!isAbsolute(candidate)) return undefined
  return resolve(candidate)
}

/** @param {string} value @param {string} [platform] */
function pathKey(value, platform = process.platform) {
  const normalized = resolve(value)
  return platform === 'win32' ? normalized.toLowerCase() : normalized
}

/** @param {string} name @param {PlatformOptions} options */
function configurationDirectory(name, options) {
  const env = options.env ?? process.env
  const home = options.home ?? homedir()
  const platform = options.platform ?? process.platform
  if (platform === 'win32') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), name)
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', name)
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), name)
}

/** @param {string} name @param {PlatformOptions} options */
function localDataDirectory(name, options) {
  const env = options.env ?? process.env
  const home = options.home ?? homedir()
  const base = normalizeAbsolutePath(env.LOCALAPPDATA, 'win32') || join(home, 'AppData', 'Local')
  return join(base, name)
}

/** @param {PlatformOptions & {directory?:string}} [options] */
export function pluginDirectory(options = {}) {
  const platform = options.platform ?? process.platform
  const explicit = normalizeAbsolutePath(options.directory, platform)
  return explicit ?? configurationDirectory('opencode-piggy-plugin', options)
}

/** 显式接口目录优先；默认先查 desktop-app.json 标记，再查新版与旧版数据目录。
 * @param {PlatformOptions & {gameDirectory?:string}} [options]
 * @returns {GameDiscovery}
 */
export function gameDiscovery(options = {}) {
  const platform = options.platform ?? process.platform
  if (options.gameDirectory) {
    return { directory: normalizeAbsolutePath(options.gameDirectory, platform) ?? resolve(options.gameDirectory) }
  }
  const env = options.env ?? process.env
  const piggyUserData = normalizeAbsolutePath(env.PIGGY_USERDATA, platform)
  if (piggyUserData) return { userData: [piggyUserData] }

  const home = options.home ?? homedir()
  /** @type {string[]} */
  const markers = []
  const markerSeen = new Set()
  const pushMarker = dshHome => {
    const base = normalizeAbsolutePath(dshHome, platform)
    if (!base) return
    const file = join(base, 'dsh-piggy', 'desktop-app.json')
    const key = pathKey(file, platform)
    if (!markerSeen.has(key)) {
      markerSeen.add(key)
      markers.push(file)
    }
  }
  pushMarker(env.DSH_HOME)
  pushMarker(join(home, '.dsh'))

  /** @type {string[]} */
  const userData = []
  const dataSeen = new Set()
  const pushUserData = dir => {
    const resolved = resolve(dir)
    const key = pathKey(resolved, platform)
    if (!dataSeen.has(key)) {
      dataSeen.add(key)
      userData.push(resolved)
    }
  }

  if (platform === 'win32') {
    pushUserData(localDataDirectory('Piggy', options))
    pushUserData(configurationDirectory('piggy', options))
  } else if (platform === 'linux') {
    const xdgData = normalizeAbsolutePath(env.XDG_DATA_HOME, platform)
    pushUserData(join(xdgData || join(home, '.local', 'share'), 'piggy'))
  } else {
    pushUserData(configurationDirectory('piggy', options))
  }
  for (const legacy of ['dsh-piggy', 'dsh-piggy-desktop']) {
    pushUserData(configurationDirectory(legacy, options))
  }

  return { userData, markers }
}

/** @param {string} filePath */
async function readSmallJson(filePath) {
  try {
    const info = await lstat(filePath)
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_DISCOVERY_META_BYTES) return undefined
    return JSON.parse(await readFile(filePath, 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR' && !(error instanceof SyntaxError)) throw error
  }
}

/** @param {string} markerPath */
async function markerEndpoint(markerPath) {
  const marker = await readSmallJson(markerPath)
  if (!marker || typeof marker !== 'object' || marker.version !== 1) return undefined
  if (marker.external?.enabled === false) return undefined
  return normalizeAbsolutePath(marker.external?.workEndpointDir)
}

/** @param {string} userData */
async function activeArchiveEndpoint(userData) {
  const selection = await readSmallJson(join(userData, 'owner-archive-selection.json'))
  const document = normalizeAbsolutePath(selection?.active?.ownerDocumentPath)
  if (selection?.version !== 1 || !document) return undefined
  const archive = relative(join(userData, 'owner-archives'), document)
  if (isAbsolute(archive) || archive.startsWith(`..${sep}`) || basename(archive) !== 'owner-document.json') return undefined
  return `${document}.work-events`
}

/** 每次发现只读取已生效的桌宠标记与存档选择，不绑定启动时的存档。
 * @param {GameDiscovery} discovery
 */
export async function* gameDirectories(discovery) {
  if ('directory' in discovery) {
    yield discovery.directory
    return
  }
  const seen = new Set()
  /** @param {string | undefined} dir */
  const nextUnique = dir => {
    if (!dir) return undefined
    const resolved = resolve(dir)
    const key = pathKey(resolved)
    if (seen.has(key)) return undefined
    seen.add(key)
    return resolved
  }

  for (const markerPath of discovery.markers ?? []) {
    const endpointDir = nextUnique(await markerEndpoint(markerPath))
    if (endpointDir) yield endpointDir
  }
  for (const userData of discovery.userData) {
    const archiveEndpoint = nextUnique(await activeArchiveEndpoint(userData))
    if (archiveEndpoint) yield archiveEndpoint
    const defaultEndpoint = nextUnique(join(userData, 'work-endpoint'))
    if (defaultEndpoint) yield defaultEndpoint
  }
}
