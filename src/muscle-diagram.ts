export const muscleRegionIds = [
  'chest', 'shoulders', 'arms', 'abdominals', 'upper-back', 'lower-back',
  'glutes', 'quadriceps', 'hamstrings', 'calves',
] as const

export type MuscleRegionId = typeof muscleRegionIds[number]

export const muscleIntensityLevels = ['none', 'low', 'medium', 'high'] as const
export const muscleIntensityLabels = { none: 'None', low: 'Low', medium: 'Medium', high: 'High' } as const
export type MuscleIntensity = typeof muscleIntensityLevels[number]
export type MuscleIntensities = Partial<Record<MuscleRegionId, MuscleIntensity>>

export const muscleRegionLabels: Record<MuscleRegionId, string> = {
  chest: 'Chest',
  shoulders: 'Shoulders',
  arms: 'Arms',
  abdominals: 'Abdominals',
  'upper-back': 'Upper back',
  'lower-back': 'Lower back',
  glutes: 'Glutes',
  quadriceps: 'Quadriceps',
  hamstrings: 'Hamstrings',
  calves: 'Calves',
}

type MuscleShape = { id: MuscleRegionId; path: string }

// Paths describe the left half of each figure and are reflected around x=110.
export const bodyOutline = `
  M110 9 C97 9 90 17 89 31 C86 32 87 42 90 46 C91 51 94 57 99 61
  L98 72 C94 78 81 79 73 82 C63 84 57 92 54 104
  C49 119 47 134 41 147 C35 158 32 175 27 191 L22 212
  C18 220 14 226 12 234 L9 246 Q9 250 12 247 L19 236
  L14 252 Q14 256 18 253 L25 240 L22 252 Q22 256 26 252
  L32 239 Q35 233 36 224 L38 211 C44 193 55 174 60 157
  C66 146 69 133 72 124 C73 140 81 156 81 173 C81 184 74 191 72 205
  C66 226 69 250 66 269 C64 279 64 288 65 297 C62 310 57 326 57 341
  C57 357 61 376 59 390 C56 398 48 403 46 409 Q45 414 53 414
  L71 414 Q80 413 78 405 L77 393 C77 382 81 369 84 357 C90 341 90 322 89 310
  C90 299 92 288 94 281 C100 265 103 252 105 239 Q106 231 110 225
`

export const muscleViews = {
  front: {
    label: 'Front',
    contours: `M91 44 Q95 59 110 64 M99 72 Q102 82 110 84 M28 218 L24 230
      M78 203 Q93 206 106 222 M70 291 Q76 300 86 293 M71 310 Q67 346 63 380 M59 390 L67 394`,
    shapes: [
      { id: 'chest', path: 'M107 91 Q92 85 80 91 Q74 96 71 109 Q77 120 88 123 Q100 125 107 116 Z' },
      { id: 'shoulders', path: 'M78 87 Q59 87 56 108 Q55 114 57 119 Q67 114 69 106 Q72 95 78 87 Z' },
      { id: 'arms', path: `M67 114 Q60 120 54 125 Q50 137 47 150 Q53 154 57 148 Q63 138 67 124 Z
        M45 155 Q38 161 35 176 L25 212 Q30 213 35 203 Q44 182 53 163 Q55 156 51 154 Z` },
      { id: 'abdominals', path: `M106 123 Q99 127 91 127 L91 142 Q98 144 106 143 Z
        M91 146 Q98 148 106 147 L106 161 Q99 163 91 160 Z
        M91 164 Q99 167 106 165 L106 196 Q96 194 92 180 Z
        M76 122 Q82 127 87 128 L88 156 Q86 163 87 175 Q83 156 79 143 Z` },
      { id: 'quadriceps', path: `M78 211 Q84 211 89 219 Q82 238 81 255 Q80 272 75 280 Q68 273 71 255 Q71 230 78 211 Z
        M92 221 Q100 227 101 239 Q98 261 89 280 Q84 286 81 282 Q85 271 85 256 Q85 239 92 221 Z` },
    ],
  },
  back: {
    label: 'Back',
    contours: `M91 44 Q95 54 101 57 Q105 60 110 60 M99 65 Q105 68 110 68
      M110 74 L110 190 Q107 200 110 221 M30 215 L25 229 M69 293 Q77 298 86 292 M68 369 L65 392 Q66 400 73 404`,
    shapes: [
      { id: 'shoulders', path: 'M78 87 Q61 87 56 106 Q55 111 56 119 Q64 115 69 108 Q74 99 78 87 Z' },
      { id: 'arms', path: `M67 114 Q57 121 53 128 L47 150 Q53 152 57 145 Q64 133 67 114 Z
        M47 155 Q40 158 36 174 L26 211 Q31 211 35 202 Q44 182 52 163 Q55 156 51 153 Z` },
      { id: 'upper-back', path: `M100 76 Q107 79 107 89 L107 133 Q99 134 95 128 Q91 111 83 101 Q80 96 81 87 Q92 83 100 76 Z
        M77 104 Q85 105 91 124 Q97 139 106 137 Q99 151 87 166 Q86 152 82 142 Q77 131 75 119 Z` },
      { id: 'lower-back', path: 'M106 143 L106 193 Q98 184 86 186 Q86 175 92 166 Q101 155 106 143 Z' },
      { id: 'glutes', path: 'M85 190 Q95 187 106 198 L106 218 Q100 228 88 224 Q76 221 76 208 Q77 197 85 190 Z' },
      { id: 'hamstrings', path: `M75 221 Q81 225 85 229 Q80 252 78 274 Q76 280 71 283 Q69 274 71 262 Q72 240 75 221 Z
        M89 229 Q98 231 102 225 Q101 247 94 265 Q89 275 85 285 Q81 281 82 273 Q83 249 89 229 Z` },
      { id: 'calves', path: `M71 301 Q76 300 77 310 Q74 325 73 342 Q70 357 65 357 Q60 350 61 336 Q62 316 71 301 Z
        M81 306 Q87 307 86 328 Q87 348 76 363 Q72 365 74 357 Q77 342 78 326 Z` },
    ],
  },
} satisfies Record<'front' | 'back', { label: string; contours: string; shapes: MuscleShape[] }>
