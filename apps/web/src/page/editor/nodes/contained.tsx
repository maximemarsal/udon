import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import { Component, type ComponentType, type ReactNode } from "react";
import { t } from "../../../i18n";

/**
 * Keeps a block that cannot be drawn (a strange address, a setting it does not expect) to its own
 * place: without it, React takes the whole page down, for everyone who opens it, and the block can
 * no longer be removed. Here it shows a line instead, which can be selected and deleted.
 */
class Boundary extends Component<{ inline: boolean; node: unknown; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error(error);
  }

  // The block changed (its settings mended, here or by someone else): it gets another chance.
  componentDidUpdate(previous: { node: unknown }) {
    if (this.state.failed && previous.node !== this.props.node) this.setState({ failed: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <NodeViewWrapper as={this.props.inline ? "span" : "div"} contentEditable={false} className={this.props.inline ? "text-faint" : "block-empty"}>
        {t("Ce bloc n'a pas pu s'afficher.")}
      </NodeViewWrapper>
    );
  }
}

export function contained<P extends ReactNodeViewProps>(View: ComponentType<P>): ComponentType<P> {
  function Contained(props: P) {
    return (
      <Boundary inline={props.node.isInline} node={props.node}>
        <View {...props} />
      </Boundary>
    );
  }
  Contained.displayName = `Contained(${View.displayName ?? View.name})`;
  return Contained;
}
