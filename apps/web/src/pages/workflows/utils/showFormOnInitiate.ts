/**
 * `settings.general.showFormOnInitiate` as saved (true, or "true"/1 from older
 * serializers). Anything else, including a workflow that never saved it, is off.
 */
export const isShowFormOnInitiate = (value: unknown): boolean =>
  value === true || value === 1 || String(value).toLowerCase() === 'true'
