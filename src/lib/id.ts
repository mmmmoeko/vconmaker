let counter = 0

/**
 * カットの id。並び替わってもフォーカスを保てるよう、生成後は不変に扱う。
 * 共有中は別々の端末で同時に作られるので、乱数も混ぜて重ならないようにする。
 */
export function newId(): string {
  counter += 1
  const random = Math.floor(Math.random() * 36 ** 5).toString(36)
  return `c${Date.now().toString(36)}${counter.toString(36)}-${random}`
}
