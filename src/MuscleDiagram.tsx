import { useId, useState } from 'react'
import { bodyOutline, muscleRegionLabels, muscleViews, type MuscleRegionId } from './muscle-diagram'
import './MuscleDiagram.css'

const intensityLabels = { none: 'None', low: 'Low', medium: 'Medium', high: 'High' } as const
const intensityLevels = ['none', 'low', 'medium', 'high'] as const
const views = ['front', 'back'] as const

type MuscleView = typeof views[number]
type Intensity = typeof intensityLevels[number]
type RegionIntensities = Partial<Record<MuscleRegionId, Intensity>>

const reflected = 'translate(220 0) scale(-1 1)'

function MuscleFigure({ view, activeRegion, intensities, onAdvanceIntensity }: {
  view: MuscleView
  activeRegion: MuscleRegionId
  intensities: RegionIntensities
  onAdvanceIntensity: (region: MuscleRegionId) => void
}) {
  const { label, contours, shapes } = muscleViews[view]

  return <figure className="muscle-figure" aria-label={`${label} muscle diagram`}>
    {/* The labeled HTML buttons provide keyboard and assistive technology access to all regions. */}
    <svg viewBox="0 0 220 424" aria-hidden="true">
      <g className="muscle-body">
        <path d={bodyOutline} />
        <path d={bodyOutline} transform={reflected} />
      </g>
      <g className="muscle-contours">
        <path d={contours} />
        <path d={contours} transform={reflected} />
      </g>
      {shapes.map(({ id, path }) => <g key={id} data-muscle-region={id}
        data-intensity={intensities[id] ?? 'none'} data-active={id === activeRegion} onClick={() => onAdvanceIntensity(id)}>
        <path d={path} />
        <path d={path} transform={reflected} />
      </g>)}
    </svg>
    <figcaption aria-live="polite" aria-atomic="true">
      <strong>{muscleRegionLabels[activeRegion]}</strong>{' · '}{intensityLabels[intensities[activeRegion] ?? 'none']}
    </figcaption>
  </figure>
}

export function MuscleDiagram() {
  const [view, setView] = useState<MuscleView>('front')
  const [activeRegion, setActiveRegion] = useState<MuscleRegionId>(muscleViews.front.shapes[0].id)
  const [intensities, setIntensities] = useState<RegionIntensities>({})
  const intensityGroup = useId()

  function changeView(nextView: MuscleView) {
    const { shapes } = muscleViews[nextView]
    setView(nextView)
    if (!shapes.some(({ id }) => id === activeRegion)) setActiveRegion(shapes[0].id)
  }

  function advanceIntensity(region: MuscleRegionId) {
    setActiveRegion(region)
    setIntensities(current => {
      const level = current[region] ?? 'none'
      const nextIndex = (intensityLevels.indexOf(level) + 1) % intensityLevels.length
      return { ...current, [region]: intensityLevels[nextIndex] }
    })
  }

  return <div className="muscle-diagram">
    <div className="muscle-map">
      <div className="muscle-view-buttons" role="group" aria-label="Muscle diagram view">
        {views.map(option => <button key={option} type="button" aria-pressed={view === option}
          onClick={() => changeView(option)}>{muscleViews[option].label}</button>)}
      </div>
      <MuscleFigure view={view} activeRegion={activeRegion} intensities={intensities} onAdvanceIntensity={advanceIntensity} />
    </div>
    <div className="muscle-region-picker">
      <p>Tap or click a muscle on the diagram to cycle its intensity. Use the list to select a muscle and the intensity controls to set an exact level.</p>
      <div className="muscle-region-buttons" role="group" aria-label="Muscle regions">
        {muscleViews[view].shapes.map(({ id }) => {
          const intensity = intensities[id] ?? 'none'
          return <button key={id} type="button" aria-pressed={id === activeRegion} onClick={() => setActiveRegion(id)}>
            {muscleRegionLabels[id]}
            <span className="muscle-region-intensity">
              <span className="muscle-intensity-swatch" data-intensity={intensity} aria-hidden="true" />
              {intensityLabels[intensity]}
            </span>
          </button>
        })}
      </div>
      <fieldset className="muscle-intensity-picker">
        <legend>{muscleRegionLabels[activeRegion]} intensity</legend>
        <div className="muscle-intensity-choices">
          {intensityLevels.map(level => <label key={level}>
            <input type="radio" name={intensityGroup} value={level} checked={(intensities[activeRegion] ?? 'none') === level}
              onChange={() => setIntensities(current => ({ ...current, [activeRegion]: level }))} />
            <span className="muscle-intensity-swatch" data-intensity={level} aria-hidden="true" />
            {intensityLabels[level]}
          </label>)}
        </div>
      </fieldset>
      <button className="muscle-clear" type="button" onClick={() => setIntensities({})}>Clear all intensities</button>
    </div>
  </div>
}
