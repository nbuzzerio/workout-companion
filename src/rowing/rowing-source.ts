export type MetricProvenance = 'measured' | 'device-reported' | 'calculated' | 'estimated' | 'manual'

export type CadenceReading =
  | { status: 'available'; value: number; unit: 'strokes/min'; provenance: MetricProvenance; timestampMs: number }
  | { status: 'missing' | 'stale' | 'unsupported' }

export interface RowingSourceSnapshot {
  source: { id: string; origin: 'simulator' | 'machine' }
  connection: 'connected' | 'connecting' | 'disconnected'
  // Stroke and metric timestamps use the same monotonic source clock in milliseconds.
  latestStroke?: { sequence: number; timestampMs: number }
  cadence: CadenceReading
}

export interface RowingSource {
  getSnapshot(): RowingSourceSnapshot
  subscribe(onUpdate: () => void): () => void
}
