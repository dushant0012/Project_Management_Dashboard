import { Children, cloneElement, isValidElement, type ReactNode } from "react";

/** Rename a label nested inside a sortable header without replacing its controls. */
export function renameHeaderContent(nodes: ReactNode, original: string, name: string): ReactNode {
  return Children.map(nodes, node => {
    if (typeof node === "string") return node.trim() === original.trim() ? name : node;
    if (!isValidElement<{ children?: ReactNode; label?: string }>(node)) return node;
    if (typeof node.props.label === "string" && node.props.label.trim() === original.trim()) return cloneElement(node, { label: name });
    if (node.props.children === undefined) return node;
    return cloneElement(node, {}, renameHeaderContent(node.props.children, original, name));
  });
}
