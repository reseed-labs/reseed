import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";

class MenuElement {
  private clickHandler?: (event: { target: unknown }) => void;
  expanded = "false";
  readonly classes = new Set<string>();
  readonly classList = {
    toggle: (name: string, enabled: boolean): void => {
      if (enabled) this.classes.add(name);
      else this.classes.delete(name);
    },
    remove: (name: string): void => {
      this.classes.delete(name);
    },
  };

  constructor(private readonly anchor = false) {}

  getAttribute(): string {
    return this.expanded;
  }

  setAttribute(_name: string, value: string): void {
    this.expanded = value;
  }

  closest(selector: string): MenuElement | null {
    return this.anchor && selector === "a" ? this : null;
  }

  addEventListener(_name: string, handler: (event: { target: unknown }) => void): void {
    this.clickHandler = handler;
  }

  click(target: unknown = this): void {
    this.clickHandler?.({ target });
  }
}

it("keeps menu visibility and aria-expanded in sync when the visitor toggles or follows a link", async () => {
  const source = await readFile(new URL("../script.js", import.meta.url), "utf8");
  const toggle = new MenuElement();
  const nav = new MenuElement();
  const elements: Record<string, MenuElement> = { ".nav-toggle": toggle, ".primary-nav": nav };
  runInNewContext(source, {
    document: { querySelector: (selector: string) => elements[selector] },
    Element: MenuElement,
  });

  toggle.click();
  expect(toggle.expanded).toBe("true");
  expect(nav.classes.has("is-open")).toBe(true);
  nav.click(null);
  expect(toggle.expanded).toBe("true");
  expect(nav.classes.has("is-open")).toBe(true);
  nav.click(new MenuElement(true));
  expect(toggle.expanded).toBe("false");
  expect(nav.classes.has("is-open")).toBe(false);
  toggle.click();
  toggle.click();
  expect(toggle.expanded).toBe("false");
  expect(nav.classes.has("is-open")).toBe(false);
});
