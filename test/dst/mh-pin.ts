export type Pins = { ci: boolean; lock: string; old: string | undefined; pinned: string | undefined; prerelease: boolean; release: string }

const build = /^https:\/\/github\.com\/nanocodexyz\/nanocode-ts\/releases\/download\/build-([a-f0-9]{7})\/nanocode-ts-\1\.tgz$/

const local = /^file:(?:.*\/)?nanocode-ts-([a-f0-9]{7})\.tgz$/

const named = /https:\/\/github\.com\/nanocodexyz\/nanocode-ts\/releases\/download\/[^\s(),}:]+|file:[^\s(),}:]*nanocode-ts-[a-f0-9]{7}\.tgz/g

export function mode(env: Record<string, string | undefined>) {
  return { ci: !!env['CI'], prerelease: env['SWARMS_DST_PRERELEASE'] === '1' }
}

export function problems(pins: Pins, least: number): string[] {
  const sha = build.exec(pins.release)?.[1]
  if (!sha) return ['the release is not one immutable build: ' + pins.release]
  if (pins.prerelease && pins.ci) return ['pre-release mode is refused under CI']
  const candidate = local.exec(pins.pinned ?? '')
  const want = pins.prerelease && candidate?.[1] === sha ? pins.pinned : pins.release
  const found: string[] = []
  if (pins.pinned !== want) found.push('package.json pins ' + pins.pinned + ', want ' + want)
  const releases = (pins.lock.match(named) ?? []).filter((release) => release !== pins.old)
  if (releases.length < least) found.push('the lockfile names the release ' + releases.length + ' times')
  const kinds = [...new Set(releases)]
  if (kinds.length !== 1 || kinds[0] !== want) found.push('the lockfile names ' + kinds.join(', ') + ', want ' + want)
  return found
}
