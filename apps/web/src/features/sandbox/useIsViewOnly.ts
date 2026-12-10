import useSandboxStore from './useSandboxStore'

/**
 * True while the trial has ended and the workspace is view only (also in "See what you built"). The API refuses
 * every write then, so create and edit buttons hide or disable themselves instead of failing on save.
 */
const useIsViewOnly = () => useSandboxStore((s) => Boolean(s.status?.locked))

export default useIsViewOnly
