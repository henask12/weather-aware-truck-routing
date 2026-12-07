/** "13h 40m", "45m", "24h 30m"; past three days "3d 4h". Seconds round to the nearest minute.
 * Hours up to 72 keep the minutes a driver's 30-minute break adds. */
export function formatDuration(seconds: number): string {
  const totalMinutes = Math.round(seconds / 60)
  const totalHours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (totalHours >= 72) return `${Math.floor(totalHours / 24)}d ${totalHours % 24}h`
  if (totalHours > 0) return `${totalHours}h ${minutes}m`
  return `${minutes}m`
}

/** Miles with one decimal below 10 and none above: "4.2 mi", "137 mi". */
export function formatMiles(miles: number): string {
  return miles < 10 ? `${miles.toFixed(1)} mi` : `${Math.round(miles).toLocaleString('en-US')} mi`
}
