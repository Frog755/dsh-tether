// Zero-dependency ISO/IEC 18004 QR Code encoder (Byte mode, EC Level L, Versions 1..20)
// Produces a crisp inline SVG string suitable for scanning by mobile cameras.

const ALIGNMENT_POSITIONS = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
  [6, 30, 58, 86],
  [6, 34, 62, 90],
]

// EC Level L table for Versions 1..20: [totalCodewords, ecCodewordsPerBlock, group1Blocks, group1Data, group2Blocks, group2Data]
const VERSION_EC_L = [
  null,
  [26, 7, 1, 19, 0, 0],
  [44, 10, 1, 34, 0, 0],
  [70, 15, 1, 55, 0, 0],
  [100, 20, 1, 80, 0, 0],
  [134, 26, 1, 108, 0, 0],
  [172, 18, 2, 68, 0, 0],
  [196, 20, 2, 78, 0, 0],
  [242, 24, 2, 97, 0, 0],
  [292, 30, 2, 116, 0, 0],
  [346, 18, 2, 68, 2, 69],
  [404, 20, 4, 81, 0, 0],
  [466, 24, 2, 92, 2, 93],
  [532, 26, 4, 107, 0, 0],
  [581, 30, 3, 115, 1, 116],
  [655, 22, 5, 87, 1, 88],
  [733, 24, 5, 98, 1, 99],
  [815, 28, 1, 107, 5, 108],
  [901, 30, 5, 120, 1, 121],
  [991, 28, 3, 113, 4, 114],
  [1085, 28, 3, 107, 5, 108],
]

// Precomputed GF(256) exp/log tables with primitive polynomial 0x11d
const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]
}

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

const generatorPolynomials = new Map()

function rsGeneratorPoly(degree) {
  if (generatorPolynomials.has(degree)) return generatorPolynomials.get(degree)
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    const root = GF_EXP[i]
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], root)
    }
    poly = next
  }
  generatorPolynomials.set(degree, poly)
  return poly
}

function rsRemainder(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount)
  const rem = new Uint8Array(ecCount)
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0]
    for (let j = 0; j < ecCount - 1; j++) rem[j] = rem[j + 1] ^ gfMul(gen[j + 1], factor)
    rem[ecCount - 1] = gfMul(gen[ecCount], factor)
  }
  return rem
}

function chooseVersion(byteLen) {
  for (let v = 1; v < VERSION_EC_L.length; v++) {
    const [, , g1b, g1d, g2b, g2d] = VERSION_EC_L[v]
    const totalDataBytes = g1b * g1d + g2b * g2d
    const countBits = v <= 9 ? 8 : 16
    const overheadBits = 4 + countBits
    const capacityBytes = Math.floor((totalDataBytes * 8 - overheadBits) / 8)
    if (byteLen <= capacityBytes) return v
  }
  throw new RangeError(`QR payload too large (${byteLen} bytes)`)
}

function encodeDataCodewords(bytes, version) {
  const [, , g1b, g1d, g2b, g2d] = VERSION_EC_L[version]
  const totalDataBytes = g1b * g1d + g2b * g2d
  const bits = []
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1)
  }
  // Byte mode indicator (0100)
  pushBits(0b0100, 4)
  pushBits(bytes.length, version <= 9 ? 8 : 16)
  for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8)

  const maxBits = totalDataBytes * 8
  const terminatorLen = Math.min(4, maxBits - bits.length)
  pushBits(0, terminatorLen)
  while (bits.length % 8 !== 0) bits.push(0)

  const out = new Uint8Array(totalDataBytes)
  let byteIdx = 0
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j]
    out[byteIdx++] = b
  }
  const padBytes = [0xec, 0x11]
  let padIdx = 0
  while (byteIdx < totalDataBytes) {
    out[byteIdx++] = padBytes[padIdx]
    padIdx ^= 1
  }
  return out
}

function interleaveCodewords(data, version) {
  const [, ecPerBlock, g1b, g1d, g2b, g2d] = VERSION_EC_L[version]
  const blocks = []
  let offset = 0
  for (let i = 0; i < g1b; i++) {
    const slice = data.subarray(offset, offset + g1d)
    offset += g1d
    blocks.push({ data: slice, ec: rsRemainder(slice, ecPerBlock) })
  }
  for (let i = 0; i < g2b; i++) {
    const slice = data.subarray(offset, offset + g2d)
    offset += g2d
    blocks.push({ data: slice, ec: rsRemainder(slice, ecPerBlock) })
  }

  const maxDataLen = Math.max(g1d, g2d)
  const result = []
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of blocks) {
      if (i < blk.data.length) result.push(blk.data[i])
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const blk of blocks) result.push(blk.ec[i])
  }
  return result
}

function bchFormatBits(ecLevelBits, maskPattern) {
  const data = (ecLevelBits << 3) | maskPattern
  let rem = data << 10
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10)
  }
  return ((data << 10) | rem) ^ 0x5412
}

function bchVersionBits(version) {
  let rem = version << 12
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) rem ^= 0x1f25 << (i - 12)
  }
  return (version << 12) | rem
}

function buildMatrix(codewords, version) {
  const size = version * 4 + 17
  const modules = Array.from({ length: size }, () => new Uint8Array(size))
  const isFunction = Array.from({ length: size }, () => new Uint8Array(size))

  const setFunc = (r, c, dark) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return
    modules[r][c] = dark ? 1 : 0
    isFunction[r][c] = 1
  }

  // Finder patterns + separators
  const drawFinder = (top, left) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr
        const c = left + dc
        if (r < 0 || r >= size || c < 0 || c >= size) continue
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4
        setFunc(r, c, inOuter && (onBorder || inCore))
      }
    }
  }
  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0)
    setFunc(i, 6, i % 2 === 0)
  }

  // Alignment patterns (skip the 3 corners occupied by finder patterns)
  const centers = ALIGNMENT_POSITIONS[version]
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      const cr = centers[i]
      const cc = centers[j]
      const inTopLeft = cr <= 8 && cc <= 8
      const inTopRight = cr <= 8 && cc >= size - 9
      const inBottomLeft = cr >= size - 9 && cc <= 8
      if (inTopLeft || inTopRight || inBottomLeft) continue
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc))
          setFunc(cr + dr, cc + dc, dist === 2 || dist === 0)
        }
      }
    }
  }

  // Reserve format info areas + dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(8, i, false)
      setFunc(i, 8, false)
    }
  }
  for (let i = size - 8; i < size; i++) {
    setFunc(8, i, false)
    setFunc(i, 8, false)
  }
  setFunc(size - 8, 8, true)

  // Version info (versions >= 7)
  if (version >= 7) {
    const vBits = bchVersionBits(version)
    for (let i = 0; i < 18; i++) {
      const bit = Boolean((vBits >>> i) & 1)
      const r = Math.floor(i / 3)
      const c = size - 11 + (i % 3)
      setFunc(r, c, bit)
      setFunc(c, r, bit)
    }
  }

  // Place data bits in zig-zag order
  const totalBits = codewords.length * 8
  let bitIdx = 0
  let upward = true
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx
        if (isFunction[r][c]) continue
        let dark = false
        if (bitIdx < totalBits) {
          const byteVal = codewords[bitIdx >>> 3]
          dark = Boolean((byteVal >>> (7 - (bitIdx & 7))) & 1)
          bitIdx++
        }
        modules[r][c] = dark ? 1 : 0
      }
    }
    upward = !upward
  }

  // Apply mask and pick lowest penalty
  const maskPredicates = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (_r, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ]

  const applyFormat = (grid, maskId) => {
    // EC Level L format indicator bits = 01
    const bits = bchFormatBits(0b01, maskId)
    // Copy 1 (around top-left finder, MSB=14 at (8,0) .. LSB=0 at (0,8))
    const coords1 = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
    ]
    for (let i = 0; i < 15; i++) {
      const [r, c] = coords1[i]
      grid[r][c] = (bits >>> (14 - i)) & 1
    }
    // Copy 2 (bottom-left vertical MSB 14..8, then top-right horizontal 7..0)
    for (let i = 0; i < 7; i++) grid[size - 1 - i][8] = (bits >>> (14 - i)) & 1
    for (let i = 0; i < 8; i++) grid[8][size - 8 + i] = (bits >>> (7 - i)) & 1
    grid[size - 8][8] = 1
  }

  const penaltyScore = (grid) => {
    let score = 0
    // Rule 1: adjacent runs >= 5
    for (let r = 0; r < size; r++) {
      let runColor = grid[r][0]
      let runLen = 1
      for (let c = 1; c < size; c++) {
        if (grid[r][c] === runColor) {
          runLen++
          if (runLen === 5) score += 3
          else if (runLen > 5) score += 1
        } else {
          runColor = grid[r][c]
          runLen = 1
        }
      }
    }
    for (let c = 0; c < size; c++) {
      let runColor = grid[0][c]
      let runLen = 1
      for (let r = 1; r < size; r++) {
        if (grid[r][c] === runColor) {
          runLen++
          if (runLen === 5) score += 3
          else if (runLen > 5) score += 1
        } else {
          runColor = grid[r][c]
          runLen = 1
        }
      }
    }
    // Rule 2: 2x2 blocks
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const v = grid[r][c]
        if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) score += 3
      }
    }
    // Rule 3: finder-like 1:1:3:1:1 patterns with four light modules
    // on either side. Check overlapping windows in both directions.
    for (let i = 0; i < size; i++) {
      let row = 0
      let col = 0
      for (let j = 0; j < size; j++) {
        row = ((row << 1) | grid[i][j]) & 0x7ff
        col = ((col << 1) | grid[j][i]) & 0x7ff
        if (j < 10) continue
        if (row === 0x05d || row === 0x5d0) score += 40
        if (col === 0x05d || col === 0x5d0) score += 40
      }
    }
    // Rule 4: dark ratio balance
    let darkCount = 0
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (grid[r][c]) darkCount++
    const pct = (darkCount * 100) / (size * size)
    score += Math.floor(Math.abs(pct - 50) / 5) * 10
    return score
  }

  let bestGrid = null
  let bestScore = Infinity
  for (let maskId = 0; maskId < 8; maskId++) {
    const pred = maskPredicates[maskId]
    const candidate = modules.map((row, r) => {
      const copy = new Uint8Array(row)
      for (let c = 0; c < size; c++) {
        if (!isFunction[r][c] && pred(r, c)) copy[c] ^= 1
      }
      return copy
    })
    applyFormat(candidate, maskId)
    const score = penaltyScore(candidate)
    if (score < bestScore) {
      bestScore = score
      bestGrid = candidate
    }
  }
  return bestGrid
}

export function encodeQrMatrix(text) {
  const bytes = Buffer.from(String(text), 'utf8')
  const version = chooseVersion(bytes.length)
  const data = encodeDataCodewords(bytes, version)
  const codewords = interleaveCodewords(data, version)
  return buildMatrix(codewords, version)
}

export function renderQrSvg(text, { margin = 4, darkColor = '#0F172A', lightColor = '#FFFFFF' } = {}) {
  const matrix = encodeQrMatrix(text)
  const size = matrix.length
  const total = size + margin * 2
  const parts = []
  for (let r = 0; r < size; r++) {
    const row = matrix[r]
    let c = 0
    while (c < size) {
      if (!row[c]) {
        c++
        continue
      }
      const start = c
      while (c < size && row[c]) c++
      parts.push(`M${start + margin},${r + margin}h${c - start}v1h-${c - start}z`)
    }
  }
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img" aria-label="Tether 手机配对二维码">`,
    `<rect width="${total}" height="${total}" fill="${lightColor}"/>`,
    `<path d="${parts.join('')}" fill="${darkColor}"/>`,
    '</svg>',
  ].join('')
}
