import { useState } from 'react'
import { MuscleDiagram } from './MuscleDiagram'
import { readSavedMuscleTargets } from './muscle-targets'
import type { PlanExercise } from './workouts'

export function MuscleHeatmap({ exercises = [] }: { exercises?: readonly PlanExercise[] }) {
  const [selected, setSelected] = useState<string>()
  const assigned = exercises.flatMap(exercise => {
    const intensities = readSavedMuscleTargets(exercise.musclesSource)
    return Object.keys(intensities).length ? [{ exercise, intensities }] : []
  })
  const current = assigned.find(({ exercise }) => exercise.id === selected) ?? assigned[0]
  return <details className="muscle-heatmap">
    <summary>Muscle Heatmap</summary>
    {current && <label className="muscle-exercise-picker">Heatmap exercise<select value={current.exercise.id}
      onChange={event => setSelected(event.target.value)}>
      {assigned.map(({ exercise }) => <option key={exercise.id} value={exercise.id}>{exercise.name}</option>)}
    </select></label>}
    <MuscleDiagram key={current && JSON.stringify([current.exercise.id, current.exercise.musclesSource])}
      initialIntensities={current?.intensities} />
  </details>
}
