document.querySelectorAll('[data-table-filter]').forEach((input) => {
  const table = document.querySelector(input.dataset.tableFilter);
  if (!table) return;

  input.addEventListener('input', () => {
    const query = input.value.trim().toLowerCase();
    table.querySelectorAll('tbody tr[data-table-name]').forEach((row) => {
      const name = (row.dataset.tableName || '').toLowerCase();
      row.style.display = name.includes(query) ? '' : 'none';
    });
  });
});

(() => {
  const boxes = [...document.querySelectorAll('.image-checkbox')];
  const all = document.getElementById('select-all-images');
  const button = document.getElementById('delete-selected-images');
  if (!boxes.length || !all || !button) return;

  const sync = () => {
    const selected = boxes.filter((box) => box.checked).length;
    button.disabled = selected === 0;
    all.checked = selected === boxes.length;
    all.indeterminate = selected > 0 && selected < boxes.length;
  };

  all.addEventListener('change', () => {
    boxes.forEach((box) => {
      box.checked = all.checked;
    });
    sync();
  });
  boxes.forEach((box) => box.addEventListener('change', sync));
  sync();
})();
