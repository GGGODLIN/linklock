import QRCode from 'qrcode'
import { useMemo } from 'react'
import { Text, View } from 'react-native'
import Svg, { Path, Rect } from 'react-native-svg'

export function QrSvg({
  value,
  size = 216,
}: {
  value: string
  size?: number
}) {
  const matrix = useMemo(() => {
    try {
      const qr = QRCode.create(value, { errorCorrectionLevel: 'M' })
      const count = qr.modules.size
      const data = qr.modules.data
      let path = ''
      for (let row = 0; row < count; row += 1) {
        for (let col = 0; col < count; col += 1) {
          if (data[row * count + col]) {
            path += `M${col},${row}h1v1h-1z`
          }
        }
      }
      return { count, path }
    } catch {
      return null
    }
  }, [value])

  if (!matrix) {
    return (
      <View className="items-center justify-center rounded-2xl bg-neutral-100 p-4 dark:bg-neutral-900">
        <Text className="text-xs text-neutral-500">QR payload too large to encode</Text>
      </View>
    )
  }

  const quiet = 3
  const viewBoxSize = matrix.count + quiet * 2

  return (
    <View className="items-center justify-center rounded-2xl border border-neutral-200 bg-white p-3 dark:border-neutral-700">
      <Svg height={size} viewBox={`-${quiet} -${quiet} ${viewBoxSize} ${viewBoxSize}`} width={size}>
        <Rect fill="#FFFFFF" height={viewBoxSize} width={viewBoxSize} x={-quiet} y={-quiet} />
        <Path d={matrix.path} fill="#090D16" />
      </Svg>
    </View>
  )
}
