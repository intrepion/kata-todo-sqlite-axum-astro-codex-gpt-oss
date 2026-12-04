import { For, Show, createSignal, onMount } from 'solid-js';
import { createTask, deleteTask, getTasks, updateTask } from '../lib/api';
import type { Task } from '../lib/types';

export default function TaskList() {
  const [tasks, setTasks] = createSignal<Task[]>([]);
  const [title, setTitle] = createSignal('');
  const [description, setDescription] = createSignal('');
  const [pending, setPending] = createSignal(true);
  const [error, setError] = createSignal('');

  async function run(action: () => Promise<void>, message: string) {
    setPending(true);
    setError('');
    try {
      await action();
    } catch {
      setError(message);
    } finally {
      setPending(false);
    }
  }

  onMount(() => {
    void run(async () => { setTasks(await getTasks()); }, 'Could not load tasks.');
  });

  function add(event: SubmitEvent) {
    event.preventDefault();
    if (pending() || !title().trim()) return;
    void run(async () => {
      const created = await createTask(title().trim(), description().trim() || undefined);
      setTasks(current => [...current, created]);
      setTitle('');
      setDescription('');
    }, 'Could not add the task.');
  }

  function toggle(task: Task, checkbox: HTMLInputElement) {
    const completed = checkbox.checked;
    checkbox.checked = task.completed;
    if (pending()) return;
    void run(async () => {
      const updated = await updateTask(task.id, { completed });
      setTasks(current => current.map(item => item.id === updated.id ? updated : item));
    }, 'Could not update the task.');
  }

  function remove(task: Task) {
    if (pending()) return;
    void run(async () => {
      await deleteTask(task.id);
      setTasks(current => current.filter(item => item.id !== task.id));
    }, 'Could not delete the task.');
  }

  return (
    <>
      <form class="task-form" onSubmit={add}>
        <input
          type="text"
          aria-label="New task"
          placeholder="New task"
          value={title()}
          onInput={event => setTitle(event.currentTarget.value)}
          disabled={pending()}
          required
        />
        <textarea
          aria-label="Description"
          placeholder="Description"
          value={description()}
          onInput={event => setDescription(event.currentTarget.value)}
          disabled={pending()}
        />
        <button type="submit" disabled={pending()}>Add</button>
      </form>
      <Show when={error()}>{message => <p role="alert">{message()}</p>}</Show>
      <ul>
        <For each={tasks()}>
          {task => (
            <li class="task-item">
              <input
                type="checkbox"
                aria-label={`Complete ${task.title}`}
                checked={task.completed}
                onChange={event => toggle(task, event.currentTarget)}
                disabled={pending()}
              />
              <span class={task.completed ? 'completed' : ''}>{task.title}</span>
              <button
                type="button"
                aria-label={`Delete ${task.title}`}
                onClick={() => remove(task)}
                disabled={pending()}
              >✕</button>
            </li>
          )}
        </For>
      </ul>
    </>
  );
}
