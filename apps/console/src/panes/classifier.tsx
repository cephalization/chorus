import { useQuery } from '@rocicorp/zero/react';
import { ListFilter } from 'lucide-react';
import { useState } from 'react';
import { Blank } from '@/components/blank';
import { Histogram } from '@/components/charts';
import { DecisionSplit } from '@/components/decisions';
import { Facts, Page } from '@/components/layout';
import { Panel, Stat } from '@/components/stat';
import { DecisionBadge } from '@/components/status';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { VerdictBars, VerdictCells } from '@/components/verdict';
import { clock, compact, dateTime, ms } from '@/lib/format';
import { useCounters, useMeasures, useRuntime } from '@/zero/hooks';
import { queries } from '@/zero/queries';
import type { Classification } from '@/zero/schema';

const FILTERS = {
  all: {},
  reply: { classifier: 'turn', decision: 'reply' },
  maybe: { classifier: 'turn', decision: 'maybe' },
  ignore: { classifier: 'turn', decision: 'ignore' },
  interruption: { classifier: 'overlap' },
} as const;
type FilterKey = keyof typeof FILTERS;

const Decisions = ({
  show,
  onPick,
}: {
  show: FilterKey;
  onPick: (row: Classification) => void;
}) => {
  const [rows, result] = useQuery(queries.classifications.recent({ ...FILTERS[show], limit: 200 }));
  if (!rows.length) {
    return (
      <Blank
        icon={ListFilter}
        title={result.type === 'complete' ? 'No decisions match' : 'Loading decisions…'}
      />
    );
  }
  return (
    <Table className="table-fixed">
      <TableHeader>
        <TableRow>
          <TableHead className="w-24 pl-4">Time</TableHead>
          <TableHead>Line</TableHead>
          <TableHead className="w-32">Decision</TableHead>
          <TableHead className="hidden w-44 @4xl:table-cell">Verdict</TableHead>
          <TableHead className="w-20 pr-4 text-right">Took</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((g) => (
          <TableRow key={g.id} className="cursor-pointer" onClick={() => onPick(g)}>
            <TableCell className="text-muted-foreground pl-4 font-mono text-xs tabular-nums">
              {clock(g.t)}
            </TableCell>
            <TableCell className="truncate">
              <span className="font-medium">{g.speaker}</span>{' '}
              <span className="text-muted-foreground">“{g.text}”</span>
            </TableCell>
            <TableCell>
              <DecisionBadge
                decision={g.classifier === 'overlap' ? `interruption: ${g.decision}` : g.decision}
              />
            </TableCell>
            <TableCell className="hidden @4xl:table-cell">
              <VerdictCells verdict={g.verdict} />
            </TableCell>
            <TableCell className="pr-4 text-right font-mono text-xs tabular-nums">
              {ms(g.ms)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
};

export const Classifier = () => {
  const runtime = useRuntime();
  const counters = useCounters();
  const turn = useMeasures('turnClassifier', 400);
  const overlap = useMeasures('overlapClassifier', 200);
  const [show, setShow] = useState<FilterKey>('all');
  const [picked, setPicked] = useState<Classification>();
  const counts = {
    reply: counters.get('turn:reply'),
    maybe: counters.get('turn:maybe'),
    ignore: counters.get('turn:ignore'),
  };
  const stopped = counters.get('overlap:stop');
  const talkedOver = stopped + counters.get('overlap:ignore') + counters.get('overlap:continue');

  return (
    <Page>
      <div className="grid items-stretch gap-4 @4xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <Panel
          title="Reply decisions"
          description={`${compact(counts.reply + counts.maybe + counts.ignore)} lines classified · ${runtime?.classifier ?? 'no model'}`}
        >
          <DecisionSplit counts={counts} detailed />
        </Panel>
        <Stat
          label="Reply classifier latency"
          value={turn.p50 === null ? '–' : ms(turn.p50)}
          hint={`p95 ${ms(turn.p95)} · last ${turn.count}`}
        >
          <Histogram values={turn.values} tone="info" />
        </Stat>
        <Stat
          label="Speech during playback"
          value={compact(talkedOver)}
          hint={`Playback stopped ${compact(stopped)} times · interruption classifier p50 ${ms(overlap.p50)}`}
        />
      </div>

      <Panel
        title="Recent decisions"
        description="Cells are probabilities: green is 70% or more, amber 30% or more. Select a row for exact values."
        flush
        action={
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={show}
            onValueChange={(next) => next && setShow(next as FilterKey)}
          >
            {(Object.keys(FILTERS) as FilterKey[]).map((key) => (
              <ToggleGroupItem key={key} value={key} className="capitalize">
                {key}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        }
      >
        <Decisions show={show} onPick={setPicked} />
      </Panel>

      <Sheet open={picked !== undefined} onOpenChange={(open) => !open && setPicked(undefined)}>
        <SheetContent>
          {picked && (
            <>
              <SheetHeader>
                <SheetTitle className="flex items-center gap-2">
                  <DecisionBadge decision={picked.decision} />
                  {picked.speaker}
                </SheetTitle>
                <SheetDescription>“{picked.text}”</SheetDescription>
              </SheetHeader>
              <div className="flex flex-col gap-6 px-4">
                <Facts
                  rows={[
                    ['Classifier', picked.classifier === 'turn' ? 'reply' : 'interruption'],
                    ['When', dateTime(picked.t)],
                    ['Took', ms(picked.ms)],
                    ['Session', picked.sessionId],
                  ]}
                />
                <VerdictBars verdict={picked.verdict} />
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </Page>
  );
};
