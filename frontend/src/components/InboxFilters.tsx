import { type ChangeEvent } from 'react';

import { type StageOption, type Tag } from './types';

/**
 * Stage + tag filters for the inbox. Both narrow together (AND), and multiple tags must all be
 * present on a lead (match-ALL) — the same semantics the server applies.
 */
type Props = {
  stages: StageOption[];
  tags: Tag[];
  stage: string | null;
  tagIds: string[];
  onStageChange: (stage: string | null) => void;
  onTagsChange: (tagIds: string[]) => void;
};

const InboxFilters = ({ stages, tags, stage, tagIds, onStageChange, onTagsChange }: Props) => {
  const activeStages = stages.filter((entry) => entry.status !== 'archived');
  const activeTags = tags.filter((entry) => entry.status !== 'archived');
  const selectedTags = activeTags.filter((tag) => tagIds.includes(tag.id));
  const availableTags = activeTags.filter((tag) => !tagIds.includes(tag.id));
  const hasFilters = Boolean(stage) || tagIds.length > 0;

  const handleAddTag = (event: ChangeEvent<HTMLSelectElement>) => {
    const tagId = event.target.value;
    if (tagId) {
      onTagsChange([...tagIds, tagId]);
    }
  };

  // Renders into the inbox's shared filter row (a wrapping flex container): the two selects sit
  // inline as chips, and the chosen tags drop onto their own line below them.
  return (
    <>
      <select
        aria-label="Filter by stage"
        value={stage ?? ''}
        data-active={Boolean(stage)}
        onChange={(event) => onStageChange(event.target.value || null)}
        className="crm-chip-select"
      >
        <option value="">All stages</option>
        {activeStages.map((entry) => (
          <option key={entry.key} value={entry.key}>
            {entry.label}
          </option>
        ))}
      </select>

      {availableTags.length > 0 ? (
        <select aria-label="Filter by tag" value="" onChange={handleAddTag} className="crm-chip-select">
          <option value="">Tag…</option>
          {availableTags.map((tag) => (
            <option key={tag.id} value={tag.id}>
              {tag.name}
            </option>
          ))}
        </select>
      ) : null}

      {selectedTags.length > 0 || hasFilters ? (
        <div className="flex basis-full flex-wrap items-center gap-1.5 pt-0.5">
          {selectedTags.map((tag) => (
            <span key={tag.id} className="crm-active-chip">
              {tag.name}
              <button
                type="button"
                aria-label={`Remove ${tag.name} filter`}
                onClick={() => onTagsChange(tagIds.filter((id) => id !== tag.id))}
              >
                ×
              </button>
            </span>
          ))}
          {selectedTags.length > 1 ? <span className="text-caption text-fg-subtle">matches all</span> : null}
          {hasFilters ? (
            <button
              type="button"
              onClick={() => {
                onStageChange(null);
                onTagsChange([]);
              }}
              className="text-caption font-medium text-brand hover:underline"
            >
              Clear filters
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );
};

export default InboxFilters;
