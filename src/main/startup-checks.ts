export type StartupCheckPolicy = {
  enabled: boolean
  backgroundTest: boolean
  forceInTest?: boolean
}

export function shouldRunStartupChecks(policy: StartupCheckPolicy): boolean {
  if (!policy.enabled) return false
  if (policy.backgroundTest && !policy.forceInTest) return false
  return true
}

export type StartupCheckTargets = {
  checkVK: () => Promise<unknown>
  checkSpotify: () => Promise<unknown>
}

export async function runStartupConnectionChecks(
  policy: StartupCheckPolicy,
  targets: StartupCheckTargets,
): Promise<boolean> {
  if (!shouldRunStartupChecks(policy)) return false
  await Promise.allSettled([targets.checkVK(), targets.checkSpotify()])
  return true
}
