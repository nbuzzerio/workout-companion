import { muscleIntensityLevels, muscleRegionIds, type MuscleIntensities } from './muscle-diagram'

export function parseMuscleTargets(value: string): MuscleIntensities {
  const targets: MuscleIntensities = {}
  if (!value.trim()) return targets

  for (const entry of value.split(',')) {
    const [name, level, ...extra] = entry.split(':').map(part => part.trim().toLowerCase())
    if (!name || !level || extra.length) throw new Error('Use comma-separated muscle:intensity pairs, such as chest:high, arms:low.')
    const region = muscleRegionIds.find(id => id === name)
    if (!region) throw new Error(`Unknown muscle "${name}". Use ${muscleRegionIds.join(', ')}.`)
    const intensity = muscleIntensityLevels.find(id => id === level)
    if (!intensity) throw new Error(`Invalid intensity "${level}" for ${region}. Use ${muscleIntensityLevels.join(', ')}.`)
    if (targets[region] !== undefined) throw new Error(`Muscle "${region}" appears more than once. Give it one intensity.`)
    targets[region] = intensity
  }
  return targets
}

export function formatMuscleTargets(targets: MuscleIntensities): string {
  return muscleRegionIds.flatMap(region => targets[region] === undefined ? [] : `${region}:${targets[region]}`).join(', ')
}

export function readSavedMuscleTargets(value = ''): MuscleIntensities {
  // Older records can contain arbitrary source text. Leave that data in the record.
  try { return parseMuscleTargets(value) }
  catch { return {} }
}
