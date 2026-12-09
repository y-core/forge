/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import { describe, expect, it } from "bun:test";

import { readAttribute, readAttributes, readClasses, diffClasses } from "../../testing/markup";
import { render } from "../../testing/render";
import { createCheckableGroup } from "./checkable-group";
import { FieldDescription, FieldError } from "./field";

const Radio = createCheckableGroup("radio");
const Checkbox = createCheckableGroup("checkbox");

const ROOT = { "data-size": "md", "data-orientation": "vertical" };
const DESCRIPTION = 'data-slot="field-description"';
const ERROR = 'data-slot="field-error"';

const GROUPS = [
  { input: "checkbox", Group: Checkbox, root: { ...ROOT, "data-slot": "checkbox-group" }, invalid: { "data-invalid": "" } },
  {
    input: "radio",
    Group: Radio,
    root: { ...ROOT, "data-slot": "radio-group", role: "radiogroup" },
    invalid: { "data-invalid": "", "aria-invalid": "true" },
  },
] as const;

function idsAndRefs(html: string): string[] {
  return [...html.matchAll(/(?:^|\s)(?:id|for|aria-describedby)="([^"]*)"/g)].flatMap((match) => (match[1] ?? "").split(" "));
}

describe("createCheckableGroup — the root", () => {
  it("a radio group is a radiogroup", async () => {
    expect(readAttributes(await render(<Radio name='plan' />))).toEqual({ ...ROOT, "data-slot": "radio-group", role: "radiogroup" });
  });

  it("a checkbox group carries no role, leaving the fieldset's own group role", async () => {
    expect(readAttributes(await render(<Checkbox name='plan' />))).toEqual({ ...ROOT, "data-slot": "checkbox-group" });
  });
});

describe("createCheckableGroup — the item", () => {
  for (const input of ["radio", "checkbox"] as const) {
    it(`a ${input} group's item input has that type`, async () => {
      const Group = createCheckableGroup(input);

      expect(readAttribute(await render(<Group.Item name='plan' value='free' />), "type", 'name="plan"')).toBe(input);
    });
  }

  it("a radio input is round and a checkbox input is square, and no other class token differs", async () => {
    const radio = await render(<Radio.Item name='plan' value='free' />);
    const checkbox = await render(<Checkbox.Item name='plan' value='free' />);

    expect(diffClasses(radio, checkbox, 'name="plan"')).toEqual({ added: ["rounded-full"], dropped: ["rounded-sm"] });
  });
});

describe("createCheckableGroup — slot tokens carry the input type as their prefix", () => {
  for (const { input, slots } of [
    { input: "radio", slots: ["radio-group", "radio-group-label", "radio-group-item", "radio-group-input"] },
    { input: "checkbox", slots: ["checkbox-group", "checkbox-group-label", "checkbox-group-item", "checkbox-group-input"] },
  ] as const) {
    it(input, async () => {
      const Group = createCheckableGroup(input);
      const html = await render(
        <Group name='plan'>
          <Group.Label>Plan</Group.Label>
          <Group.Item name='plan' value='free'>
            Free
          </Group.Item>
        </Group>,
      );

      expect([...html.matchAll(/data-slot="([^"]*)"/g)].map((match) => match[1])).toEqual([...slots]);
    });
  }
});

describe("createCheckableGroup — the root's size reaches its own Item", () => {
  for (const input of ["radio", "checkbox"] as const) {
    it(input, async () => {
      const Group = createCheckableGroup(input);
      const grouped = await render(
        <Group name='plan' size='lg'>
          <Group.Item name='plan' value='free' />
        </Group>,
      );
      const sizedAlone = await render(<Group.Item name='plan' value='free' size='lg' />);
      const unsized = await render(<Group.Item name='plan' value='free' />);

      expect(readClasses(grouped, 'name="plan"')).toEqual(readClasses(sizedAlone, 'name="plan"'));
      expect(readClasses(grouped, 'name="plan"')).not.toEqual(readClasses(unsized, 'name="plan"'));
    });
  }

  it("an Item from a different group call is not sized by this root", async () => {
    const html = await render(
      <Radio name='plan' size='lg'>
        <Checkbox.Item name='plan' value='free' />
      </Radio>,
    );

    expect(readClasses(html, 'name="plan"')).toEqual(readClasses(await render(<Checkbox.Item name='plan' value='free' />), 'name="plan"'));
  });

  for (const { input, Group } of GROUPS) {
    it(`a ${input} group sizes each input from the root, and an item's own size wins`, async () => {
      const html = await render(
        <Group name='plan' size='lg'>
          <Group.Item name='plan' value='a' />
          <Group.Item name='plan' value='b' size='sm' />
        </Group>,
      );

      expect([readClasses(html, 'value="a"').at(-1), readClasses(html, 'value="b"').at(-1)]).toEqual(["size-5", "size-3.5"]);
    });
  }
});

describe("createCheckableGroup — description and error", () => {
  for (const [input, Group] of [
    ["radio", Radio],
    ["checkbox", Checkbox],
  ] as const) {
    it(`a ${input} group's Description and Error are the field's own`, () => {
      expect(Group.Description).toBe(FieldDescription);
      expect(Group.Error).toBe(FieldError);
    });
  }
});

describe("createCheckableGroup — aria-describedby names only what renders", () => {
  for (const { input, Group, root, invalid } of GROUPS) {
    it(`a ${input} group with no description emits no aria-describedby at all`, async () => {
      expect(
        readAttributes(
          await render(
            <Group name='plan'>
              <Group.Item name='plan' value='free'>
                Free
              </Group.Item>
            </Group>,
          ),
        ),
      ).toEqual(root);
    });

    it(`a ${input} group's declared description wires the IDREF, and the description element carries that id`, async () => {
      const html = await render(
        <Group name='plan' description>
          <Group.Description name='plan'>Change it any time.</Group.Description>
        </Group>,
      );

      expect(readAttributes(html)).toEqual({ ...root, "aria-describedby": "field-plan-description" });
      expect(readAttributes(html, DESCRIPTION)).toEqual({ "data-slot": "field-description", id: "field-plan-description" });
    });

    it(`an invalid ${input} group with no description names the error alone, and the error claims no live-region role`, async () => {
      const html = await render(
        <Group name='plan' error='Choose a plan.'>
          <Group.Error name='plan'>Choose a plan.</Group.Error>
        </Group>,
      );

      expect(readAttributes(html)).toEqual({ ...root, ...invalid, "aria-describedby": "field-plan-error" });
      expect(readAttributes(html, ERROR)).toEqual({ "data-slot": "field-error", id: "field-plan-error" });
    });

    it(`an invalid ${input} group with a description names both, description first`, async () => {
      const html = await render(
        <Group name='plan' description error='Choose a plan.'>
          <Group.Description name='plan'>Change it any time.</Group.Description>
          <Group.Error name='plan'>Choose a plan.</Group.Error>
        </Group>,
      );

      expect(readAttribute(html, "aria-describedby")).toBe("field-plan-description field-plan-error");
      expect(idsAndRefs(html)).toEqual(["field-plan-description", "field-plan-error", "field-plan-description", "field-plan-error"]);
    });
  }
});

describe("createCheckableGroup — a caller's aria-describedby joins the derived ids rather than replacing them", () => {
  for (const { input, Group, root } of GROUPS) {
    it(`a ${input} group lists the caller's id ahead of the description and the error`, async () => {
      expect(
        readAttribute(
          await render(
            <Group name='plan' description error='x' aria-describedby='hint'>
              <Group.Description name='plan'>Help</Group.Description>
              <Group.Error name='plan'>x</Group.Error>
            </Group>,
          ),
          "aria-describedby",
        ),
      ).toBe("hint field-plan-description field-plan-error");
    });

    it(`a ${input} group names a derived id the caller already wrote once, in the caller's position`, async () => {
      expect(
        readAttribute(
          await render(
            <Group name='plan' description error='x' aria-describedby='field-plan-error'>
              <Group.Description name='plan'>Help</Group.Description>
              <Group.Error name='plan'>x</Group.Error>
            </Group>,
          ),
          "aria-describedby",
        ),
      ).toBe("field-plan-error field-plan-description");
    });

    it(`a ${input} group emits no aria-describedby for an empty caller value when nothing derived renders`, async () => {
      expect(readAttributes(await render(<Group name='plan' aria-describedby='' />))).toEqual(root);
    });
  }
});

describe("createCheckableGroup — a name must be a single id token", () => {
  for (const { input, Group, root } of GROUPS) {
    const INPUT = `data-slot="${input}-group-input"`;
    const ITEM = { type: input, "data-slot": `${input}-group-input` };

    it(`a ${input} item value containing a space declares no id, while the value itself passes through verbatim`, async () => {
      expect(
        readAttributes(
          await render(
            <Group name='pets'>
              <Group.Item name='pets' value='a b'>
                A B
              </Group.Item>
            </Group>,
          ),
          INPUT,
        ),
      ).toEqual({ ...ITEM, name: "pets", value: "a b" });
    });

    it(`a ${input} group name containing a space suppresses its items' ids too`, async () => {
      const html = await render(
        <Group name='fav pet'>
          <Group.Item name='fav pet' value='cat'>
            Cat
          </Group.Item>
        </Group>,
      );

      expect(readAttributes(html, INPUT)).toEqual({ ...ITEM, name: "fav pet", value: "cat" });
      expect(idsAndRefs(html)).toEqual([]);
    });

    it(`a ${input} scope containing a space suppresses the item id rather than emitting a two-token one`, async () => {
      const html = await render(
        <Group name='plan' scope='a b'>
          <Group.Item name='plan' scope='a b' value='free'>
            Free
          </Group.Item>
        </Group>,
      );

      expect(readAttributes(html, INPUT)).toEqual({ ...ITEM, name: "plan", value: "free" });
      expect(idsAndRefs(html)).toEqual([]);
    });

    it(`a tab or newline in a ${input} item value suppresses the id just as a space does`, async () => {
      const html = await render(
        <Group name='pets'>
          <Group.Item name='pets' value={"a\tb"}>
            A B
          </Group.Item>
          <Group.Item name='pets' value={"c\nd"}>
            C D
          </Group.Item>
        </Group>,
      );

      expect(idsAndRefs(html)).toEqual([]);
    });

    it(`a ${input} group name containing a space emits no aria-describedby, and its description no id`, async () => {
      const html = await render(
        <Group name='fav pet' description>
          <Group.Description name='fav pet'>Pick one.</Group.Description>
        </Group>,
      );

      expect(readAttributes(html)).toEqual(root);
      expect(readAttributes(html, DESCRIPTION)).toEqual({ "data-slot": "field-description" });
    });
  }
});

describe("createCheckableGroup — two same-named groups on one page", () => {
  for (const { input, Group } of GROUPS) {
    const twoGroups = (scoped: boolean) => {
      const group = (scope: string) => {
        const naming = scoped ? { name: "plan", scope } : { name: "plan" };
        return (
          <Group {...naming} description>
            <Group.Description {...naming}>Change it any time.</Group.Description>
            <Group.Item {...naming} value='free'>
              Free
            </Group.Item>
          </Group>
        );
      };
      return (
        <div>
          {group("personal")}
          {group("team")}
        </div>
      );
    };

    it(`two ${input} groups collide on every id — item as well as description — without a scope`, async () => {
      const ids = idsAndRefs(await render(twoGroups(false)));

      expect(ids).toEqual([
        "field-plan-description",
        "field-plan-description",
        "field-plan-free",
        "field-plan-description",
        "field-plan-description",
        "field-plan-free",
      ]);
      expect(new Set(ids).size).toBe(2);
    });

    it(`two ${input} groups keep every id distinct once each carries a scope`, async () => {
      const ids = idsAndRefs(await render(twoGroups(true)));

      expect(ids).toEqual([
        "field-personal-plan-description",
        "field-personal-plan-description",
        "field-personal-plan-free",
        "field-team-plan-description",
        "field-team-plan-description",
        "field-team-plan-free",
      ]);
      expect(new Set(ids).size).toBe(4);
    });
  }
});

describe("createCheckableGroup — size, invalid and busy", () => {
  for (const { input, Group, root, invalid } of GROUPS) {
    const INPUT = `data-slot="${input}-group-input"`;

    it(`a ${input} group names the size it was given on the attribute a stylesheet and a reader both key on`, async () => {
      expect([
        readAttributes(await render(<Group name='plan' />)),
        readAttributes(await render(<Group name='plan' size='sm' />)),
        readAttributes(await render(<Group name='plan' size='lg' />)),
      ]).toEqual([root, { ...root, "data-size": "sm" }, { ...root, "data-size": "lg" }]);
    });

    it(`a ${input} group marks busyness for a stylesheet and for assistive technology, since aria-busy is a global state`, async () => {
      expect(readAttributes(await render(<Group name='plan' busy />))).toEqual({ ...root, "data-busy": "", "aria-busy": "true" });
    });

    it(`a caller's own aria attribute on a ${input} group survives the state spread`, async () => {
      expect(readAttributes(await render(<Group name='plan' error='Required' aria-label='Plan' />))).toEqual({
        ...root,
        ...invalid,
        "aria-describedby": "field-plan-error",
        "aria-label": "Plan",
      });
    });

    it(`a ${input} Item sizes its own box rather than inheriting the group's`, async () => {
      expect(
        diffClasses(await render(<Group.Item name='plan' value='a' size='lg' />), await render(<Group.Item name='plan' value='a' />), INPUT),
      ).toEqual({ added: ["size-5"], dropped: ["size-4"] });
    });

    it(`a ${input} Item carries its own invalid and busy state, where the role does allow the aria`, async () => {
      expect(readAttributes(await render(<Group.Item name='plan' value='a' invalid busy />), INPUT)).toEqual({
        type: input,
        "data-slot": `${input}-group-input`,
        id: "field-plan-a",
        name: "plan",
        value: "a",
        "data-invalid": "",
        "data-busy": "",
        "aria-invalid": "true",
        "aria-busy": "true",
      });
    });
  }
});
