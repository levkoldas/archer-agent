"use client";

import {
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical } from "lucide-react";
import { useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";
import { cn } from "@/lib/utils";

type SortableListProps<T> = {
  items: T[];
  getId: (item: T) => string;
  renderItem: (item: T, options: { dragHandle: ReactNode }) => ReactNode;
  onMove: (id: string, beforeId: string | null) => void;
  className?: string;
  itemClassName?: string;
  disabled?: boolean;
};

function SortableRow<T>({
  item,
  getId,
  renderItem,
  itemClassName,
  disabled,
  reducedMotion,
}: {
  item: T;
  getId: (item: T) => string;
  renderItem: SortableListProps<T>["renderItem"];
  itemClassName?: string;
  disabled?: boolean;
  reducedMotion: boolean;
}) {
  const id = getId(item);
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id,
    ...(disabled !== undefined ? { disabled } : {}),
  });

  const style = reducedMotion
    ? undefined
    : {
        transform: CSS.Transform.toString(transform),
        transition,
      };

  const dragHandle = (
    <button
      ref={setActivatorNodeRef}
      type="button"
      className={cn("sortable-drag-handle", disabled && "is-disabled")}
      aria-label="Drag to reorder"
      disabled={disabled}
      {...attributes}
      {...listeners}
    >
      <GripVertical size={14} aria-hidden />
    </button>
  );

  return (
    <li
      ref={setNodeRef}
      style={style}
      className={cn("sortable-list-item", isDragging && "is-dragging", itemClassName)}
    >
      {renderItem(item, { dragHandle })}
    </li>
  );
}

export function SortableList<T>({
  items,
  getId,
  renderItem,
  onMove,
  className,
  itemClassName,
  disabled = false,
}: SortableListProps<T>) {
  const reducedMotion = useReducedMotion();

  const ids = useMemo(() => items.map(getId), [items, getId]);
  const orderAtDragStart = useRef<string[] | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  function handleDragEnd(event: DragEndEvent) {
    const previous = orderAtDragStart.current;
    orderAtDragStart.current = null;
    const { active, over } = event;
    if (disabled || !over || active.id === over.id) return;
    // A refetch may replace the order during a drag; don't rebase the drop.
    if (!previous || previous.length !== ids.length || previous.some((id, index) => id !== ids[index])) return;

    const oldIndex = ids.indexOf(String(active.id));
    const newIndex = ids.indexOf(String(over.id));
    if (oldIndex < 0 || newIndex < 0) return;

    const beforeId = ids[oldIndex < newIndex ? newIndex + 1 : newIndex] ?? null;
    onMove(ids[oldIndex]!, beforeId);
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={() => { orderAtDragStart.current = ids; }}
      onDragCancel={() => { orderAtDragStart.current = null; }}
      onDragEnd={handleDragEnd}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <ul className={cn("sortable-list", className)}>
          {items.map((item) => (
            <SortableRow
              key={getId(item)}
              item={item}
              getId={getId}
              renderItem={renderItem}
              {...(itemClassName ? { itemClassName } : {})}
              disabled={disabled}
              reducedMotion={reducedMotion}
            />
          ))}
        </ul>
      </SortableContext>
    </DndContext>
  );
}

const reducedMotionQuery = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(onChange: () => void) {
  const media = window.matchMedia(reducedMotionQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function useReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeReducedMotion,
    () => window.matchMedia(reducedMotionQuery).matches,
    () => false,
  );
}
