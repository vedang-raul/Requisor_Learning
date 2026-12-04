"use client";

// The error boundary around the lecture video player (plan task 4.2.11, D9). It wraps
// LazyHlsPlayer and nothing else, and catches what the player throws while React renders it or
// runs its effect, such as a player chunk that failed to load or a throw from attachHls. hls.js
// reports its own errors later, as events, so those never reach it. In the player's place it
// leaves a black box and tells the container, which shows "This video couldn't be played." with
// Try again. It never resets itself: React keeps a failed chunk load and throws it again on every
// render, so after a catch Try again reloads the page instead (D9). Next requires error boundaries
// to be Client Components, and React has them only as classes.
import { Component, type ReactNode } from "react";

type PlayerErrorBoundaryProps = {
  /** Called once the player has thrown, so the container can show the error with Try again. */
  readonly onCatch: () => void;
  /** LazyHlsPlayer, and nothing else. */
  readonly children: ReactNode;
};

type PlayerErrorBoundaryState = { readonly failed: boolean };

export class PlayerErrorBoundary extends Component<PlayerErrorBoundaryProps, PlayerErrorBoundaryState> {
  state: PlayerErrorBoundaryState = { failed: false };

  // React passes what was thrown, but whatever it was, the player can't go on.
  static getDerivedStateFromError(): PlayerErrorBoundaryState {
    return { failed: true };
  }

  // Our code logs nothing: Next already logs the errors a boundary catches, in dev and in
  // production (plan fact 26). It skips only its own control-flow errors, such as redirect() and
  // notFound(), which the player never throws. onCatch gets no error either, so the container has
  // nothing to log.
  componentDidCatch(): void {
    this.props.onCatch();
  }

  render(): ReactNode {
    // The same black box the player and its loading placeholder draw, so the frame keeps its shape.
    // Screen readers skip it: the container's message says what happened.
    if (this.state.failed) return <div aria-hidden="true" className="aspect-video w-full bg-black" />;
    return this.props.children;
  }
}
