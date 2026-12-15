<script lang="ts">
  import { formatModicon, type RegisterTableName } from '../../decode/registerMap';

  let {
    bits,
    startAddress,
    table,
  }: { bits: boolean[]; startAddress: number | null; table: RegisterTableName } = $props();
</script>

<div class="wrap">
  <table>
    <caption class="sr">Decoded bits</caption>
    <thead>
      <tr>
        <th scope="col">Address</th>
        <th scope="col">{table === 'coils' ? '0xxxx' : '1xxxx'}</th>
        <th scope="col">Value</th>
      </tr>
    </thead>
    <tbody>
      {#each bits as bit, i (i)}
        <tr>
          <td class="mono num">{startAddress === null ? `+${i}` : startAddress + i}</td>
          <td class="mono num"
            >{startAddress === null ? '—' : formatModicon(table, startAddress + i)}</td
          >
          <td class="mono" class:on={bit}>{bit ? '1 (ON)' : '0 (OFF)'}</td>
        </tr>
      {/each}
    </tbody>
  </table>
</div>

<style>
  .wrap {
    max-height: 22rem;
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  table {
    border-collapse: collapse;
    width: 100%;
  }
  th,
  td {
    padding: 0.2rem 0.7rem;
    text-align: left;
    border-bottom: 1px solid var(--border);
  }
  th {
    position: sticky;
    top: 0;
    background: var(--panel-2);
  }
  .num,
  th:nth-child(-n + 2) {
    text-align: right;
  }
  .on {
    color: var(--ok);
    font-weight: 600;
  }
  .sr {
    position: absolute;
    left: -9999px;
  }
</style>
