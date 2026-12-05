// Where the uploads provider sits in the app shell (plan task 3.2a, decision 1): above Shell's
// session gate, which swaps the page for a white screen whenever the session loads or is gone, as
// it does while next-auth's update() runs. So an upload outlives page changes and session
// refreshes. Everything app-shell.tsx imports is a stand-in, and the provider is a marked div
// around its children, so the markup shows where it is. The store gives the gate's white screen:
// not hydrated, no user. A server render runs no effect, so Shell's effects and handlers stay
// unrun here; Shell's own layout is outside this test.
import * as React from "react";
import { createElement, Suspense, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppShell } from "@/app/app/app-shell";
import { UniversityLayoutProvider } from "@/components/layout/university-layout-context";
import { UploadsProvider } from "@/components/layout/uploads-provider";

jest.mock("@/components/layout/sidebar", () => ({ Sidebar: () => null }));
jest.mock("@/components/layout/topbar", () => ({ Topbar: () => null }));
jest.mock("@/lib/store", () => ({ useStore: () => ({ state: { user: null }, hydrated: false }) }));
jest.mock("@/components/ui/gradient-blobs", () => ({ GradientBlobs: () => null }));
jest.mock("@/components/assistant/ai-assistant", () => ({ AiAssistant: () => null }));
jest.mock("@/components/onboarding/onboarding-guide", () => ({ OnboardingGuide: () => null }));
jest.mock("@/components/onboarding/onboarding-survey-tutor", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/layout/inactivity-guard", () => ({ InactivityGuard: () => null }));
jest.mock("@/components/layout/activity-tracker", () => ({ ActivityTracker: () => null }));
jest.mock("@/components/admin/view-as", () => ({ ViewingAsBanner: () => null }));
jest.mock("@/lib/utils", () => ({
  cn: (...names: unknown[]) => names.filter(Boolean).join(" "),
  REPLAY_TOUR_KEY: "requisor-replay-onboarding-tour",
}));
jest.mock("@/lib/analytics", () => ({ trackEvent: jest.fn() }));
jest.mock("@/lib/navigation/after-sign-in", () => ({ rememberAfterSignIn: jest.fn(), takeAfterSignIn: jest.fn() }));
jest.mock("next/navigation", () => ({ usePathname: () => "/app/", useRouter: () => ({ replace: jest.fn(), push: jest.fn() }) }));
jest.mock("@/components/layout/university-layout-context", () => ({
  UniversityLayoutProvider: ({ children }: { children: ReactNode }) => children,
  useUniversityLayout: () => ({ sidebarSide: "left" }),
}));
jest.mock("@/components/layout/uploads-provider", () => ({
  UploadsProvider: ({ children }: { children: ReactNode }) =>
    jest.requireActual<typeof import("react")>("react").createElement("div", { "data-uploads": "" }, children),
}));

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

type Parent = ReactElement<{ readonly children: ReactElement; readonly layout?: unknown }>;

describe("the app shell's uploads provider", () => {
  it("keeps the uploads provider above the session gate", () => {
    const markup = renderToStaticMarkup(createElement(AppShell, { layout: null, children: createElement("p", null, "page") }));
    // React marks Suspense boundaries with comments; they don't matter here.
    expect(markup.replace(/<!--[\s\S]*?-->/g, "")).toBe('<div data-uploads=""><div class="min-h-screen bg-white"></div></div>');
  });

  it("wraps the Suspense boundary bare, inside the layout provider", () => {
    // AppShell has no hooks, so it can be called as a function and its element read directly.
    const shell = AppShell({ children: createElement("p", null, "page"), layout: null }) as Parent;
    expect(shell.type).toBe(UniversityLayoutProvider);
    expect(shell.props.layout).toBeNull();
    const uploads = shell.props.children as Parent;
    expect(uploads.type).toBe(UploadsProvider);
    // A key or another prop would remount Shell, resetting its sign-out memory (app-shell.tsx:39-47).
    expect(uploads.key).toBeNull();
    expect(Object.keys(uploads.props)).toEqual(["children"]);
    expect(uploads.props.children.type).toBe(Suspense);
  });
});
