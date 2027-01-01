/** What a box cell holds, read off the X6 node, for the two hand edits of its content. */
import { ObjectExt, type Node } from '@antv/x6'
import { boxContentOf, grownBoxSize } from './canvas-box-content'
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

/**
 * A box that gains its first row by hand grows when its content and the row do not fit, and a box
 * that already had a row grows when it is narrower than the row then needs. The caller holds the
 * undo step.
 */
export function growForRow(node: Node, props: Props, hadRow: boolean): void {
  const size = node.getSize()
  const content = contentOfNode(node, labelOfNode(node), props)
  if (hadRow && size.width >= (content.row ?? 0)) return
  const grown = grownBoxSize(content, size)
  if (!ObjectExt.isEqual(grown, size)) node.resize(grown.width, grown.height)
}
