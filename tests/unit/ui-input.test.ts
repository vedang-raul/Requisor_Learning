// The shared text fields (src/components/ui/input.tsx), drawn to static markup as a server draws them. 5.1g's
// captions area is the first tested screen that draws Input, which brought this file into the coverage report;
// these cases pin both fields. Characterization tests: the code already exists, so they pass on their first run.
import * as React from "react";
import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Input, Textarea } from "@/components/ui/input";

// The tests compile JSX to React.createElement, and input.tsx doesn't import React, as lesson-captions.test.ts says.
(globalThis as { React?: typeof React }).React = React;

type Rendered = { render: (props: Record<string, unknown>, ref: unknown) => { ref: unknown } };

describe("the shared text fields", () => {
  it("draws Input as an input with the base classes, the caller's class and its own props", () => {
    const markup = renderToStaticMarkup(
      createElement(Input, { className: "mt-2", placeholder: "Name", "aria-label": "Caption name", defaultValue: "English" }),
    );
    expect(markup.startsWith("<input ")).toBe(true);
    expect(markup).toContain('class="focus-ring h-10 w-full rounded-xl');
    expect(markup).toContain('hover:border-zinc-300 mt-2"');
    expect(markup).toContain('placeholder="Name"');
    expect(markup).toContain('aria-label="Caption name"');
    expect(markup).toContain('value="English"');
  });

  it("draws Textarea as a textarea with the base classes, the caller's class and its own props", () => {
    const markup = renderToStaticMarkup(
      createElement(Textarea, { className: "mt-1", placeholder: "Notes", rows: 4, defaultValue: "Week 1" }),
    );
    expect(markup.startsWith("<textarea ")).toBe(true);
    expect(markup).toContain('class="focus-ring min-h-[90px] w-full rounded-xl');
    expect(markup).toContain('hover:border-zinc-300 mt-1"');
    expect(markup).toContain('placeholder="Notes"');
    expect(markup).toContain('rows="4"');
    expect(markup.endsWith(">Week 1</textarea>")).toBe(true);
  });

  it("lets the caller's class win over a base class it conflicts with", () => {
    expect(renderToStaticMarkup(createElement(Input, {}))).toContain(" h-10 ");
    expect(renderToStaticMarkup(createElement(Input, { className: "h-8" }))).not.toContain(" h-10 ");
    expect(renderToStaticMarkup(createElement(Textarea, {}))).toContain(" p-3.5 ");
    expect(renderToStaticMarkup(createElement(Textarea, { className: "p-2" }))).not.toContain(" p-3.5 ");
  });

  it("hands each field's ref to its element and names both", () => {
    const inputRef = createRef<HTMLInputElement>();
    const textRef = createRef<HTMLTextAreaElement>();
    expect((Input as unknown as Rendered).render({}, inputRef).ref).toBe(inputRef);
    expect((Textarea as unknown as Rendered).render({}, textRef).ref).toBe(textRef);
    expect(Input.displayName).toBe("Input");
    expect(Textarea.displayName).toBe("Textarea");
  });
});
