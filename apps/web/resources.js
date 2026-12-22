// Keep device signals local. Only a volunteer's reduced shard weight is advertised.
export function conserve(device, battery) {
  const link = device.connection
  return !!(
    link?.saveData ||
    ['slow-2g', '2g', '3g'].includes(link?.effectiveType) ||
    device.deviceMemory <= 2 ||
    device.hardwareConcurrency <= 2 ||
    (battery?.charging === false && battery.level <= 0.2)
  )
}
