export function ExerciseInstructions({ instructions, name }: { instructions?: string; name?: string }) {
  if (!instructions?.trim()) return null
  return <details className="exercise-instructions">
    <summary>{name ? `Exercise instructions for ${name}` : 'Exercise instructions'}</summary>
    <p>{instructions}</p>
  </details>
}
