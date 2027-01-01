/** What a box cell holds, read off the X6 node, for the two hand edits of its content. */
import type { Node } from '@antv/x6'
import { boxContentOf } from './canvas-box-content'
import { measureWith } from './canvas-label'
import type { BoxContent } from './canvas-text'

type Props = Record<string, unknown>

export const labelOfNode = (node: Node): string =>
  String(node.attr('label/text') ?? node.attr('text/text') ?? '')

export const propsOfData = (data: Props): Props | undefined => data.props as Props | undefined

/** A node's data with these props, or with none. */
export function withProps(data: Props, props: Props | undefined): Props {
  const { props: _old, ...rest } = data
  void _old
  return props === undefined ? rest : { ...rest, props }
}

/** The box as the layout reads it, measured in the family it is drawn in. */
export function contentOfNode(
  node: Node,
  label: string,
  props: Props | undefined
): Omit<BoxContent, 'width' | 'height'> {
  const family = String(node.attr('text/fontFamily') ?? 'sans-serif')
  return boxContentOf(label, props, (size, weight) => measureWith(size, family, weight))
}
