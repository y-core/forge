---
title: Density, Variance, and Motion
description: "The dials that tune a forge surface, each on a scale, and the specific class and component choices each one cashes out in."
---

# Density, variance, and motion

Density, variance and motion are three dials on a 1–10 scale, and each moves specific classes and components, so a brief can move one dial without
the others.

## 1. Inferring the dials from the brief

<!-- rule:forge-ui-density-app-default --> Forge's primary target is app UI, where variance costs recognition and motion costs time.

<!-- rule:forge-ui-density-infer-from-signal --> Most briefs name a surface, not a number. A reviewer who disputes the output usually disputes this
inference, which is why it is stated.

| Signal in the brief or surrounding code | Density | Variance | Motion | What follows |
| --- | --- | --- | --- | --- |
| A data table, or a log viewer | 8 | 2 | 1 | `sm` controls, `Separator` between rows, `tabular-nums` on numeric columns |
| An admin console | 7 | 3 | 2 | `Tabs` over stacked sections, one `Card` per region |
| A dashboard someone watches all day | 7 | 3 | 2 | Values dominate; chrome recedes to `--muted-foreground`; no decorative `Badge` |
| A settings page | 5 | 4 | 3 | `Field` rows in `Card.Content`, grouped by `Separator` |
| A form of more than four fields | 4 | 3 | 2 | Looser vertical rhythm, so a long form is finishable |
| A first-run or onboarding wizard | 3 | 6 | 5 | One idea per step, generous `gap-*` |
| An empty or first-load state | 3 | 5 | 3 | Space is the message (`forge-ui-empty-state`) |
| A public landing page | 3 | 7 | 5 | [`13-marketing.md`](./13-marketing.md); still requires a brief |
| A mobile-first surface | 4 | 3 | 2 | Density drops because targets cannot (§3) |
| A surface with no stated audience | 5 | 4 | 3 | Take the default and ask |

<!-- rule:forge-ui-density-conflicting-signals --> The reader scans the table's many rows and reads the wizard once, so each part takes the setting
of its own reading.

## 2. What raised density changes

<!-- rule:forge-ui-density-button-size --> The whole row moves down one size together, icon-only controls included, so the row still lines up.

<!-- rule:forge-ui-density-gap-scale --> An arbitrary value is not a density decision.

| Density | Between rows | Between groups | Section padding |
| --- | --- | --- | --- |
| 3 | `gap-6` | `gap-10` | `p-8` |
| 5 | `gap-4` | `gap-6` | `p-6` |
| 8 | `gap-2` | `gap-4` | `p-3` |

<!-- rule:forge-ui-density-separator-over-card --> A `Card` per item loosens a dense surface, and it breaks `forge-ui-no-nested-card` once the list
sits in a card.

<!-- rule:forge-ui-density-scrollarea-region --> `ScrollArea` keeps the page around a dense region reachable, and it leaves scrolling and keyboard
behavior to the platform.

<!-- rule:forge-ui-density-tabular-numerals --> Proportional digits cannot be compared down a column.

```tsx
import { Badge, Button, Card, ScrollArea, Separator } from "@y-core/forge/ui/core";

<Card>
  <Card.Content class='p-0'>
    <ScrollArea class='max-h-96'>
      <ScrollArea.Viewport label='Jobs' class='flex flex-col'>
        {jobs.map((job, i) => (
          <>
            {i > 0 && <Separator />}
            <div class='flex items-center gap-3 px-3 py-2'>
              <span class='flex-1 truncate text-sm text-foreground'>{job.name}</span>
              <span class='tabular-nums text-sm text-muted-foreground'>{job.durationMs}</span>
              <Badge appearance='outline'>{job.state}</Badge>
              <Button tone='neutral' appearance='ghost' size='sm'>
                Retry
              </Button>
            </div>
          </>
        ))}
      </ScrollArea.Viewport>
    </ScrollArea>
  </Card.Content>
</Card>;
```

## 3. What density never changes

<!-- rule:forge-ui-density-floor-holds --> Density is the usual excuse for shrinking a control until it is unusable, and the Floor has no density
setting. At density 10, `forge-ui-hit-target`, `forge-ui-contrast-floor`, `forge-ui-focus-ring`, `forge-ui-text-color-budget` and
`forge-ui-measure-cap` hold as at 3. Small text needs more contrast, so check `--muted-foreground` on `--card` on a dense surface.

## 4. Variance and motion

<!-- rule:forge-ui-density-variance-repetition --> At variance 4, the second surface of a kind copies the first: the same `Card` compound order, the
same `Button` sizes, the same `Badge` tone and appearance.

<!-- rule:forge-ui-density-motion-budget --> At motion 3, a transition explains a change of state and nothing else. How each is authored is
[`09-interaction.md` §4a](./09-interaction.md#4a-declarative-entry-and-exit).
