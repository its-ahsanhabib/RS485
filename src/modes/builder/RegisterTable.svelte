<script lang="ts">
  import {
    decodeRegisterBlock,
    TYPE_WORDS,
    type DataType,
    type WordOrder,
  } from '../../decode/dataTypes';
  import { formatModicon, type RegisterTableName } from '../../decode/registerMap';

  let {
    registers,
    startAddress,
    table,
    type,
    order,
  }: {
    registers: number[];
    startAddress: number | null;
    table: RegisterTableName;
    type: DataType;
    order: WordOrder;
  } = $props();

  const rows = $derived(decodeRegisterBlock(registers, type, order));
  const wide = $derived(TYPE_WORDS[type] > 1);
</script>

<div class="wrap">
  <table>
    <caption class="sr">Decoded registers</caption>
    <thead>
      <tr>
        <th scope="col">Address</th>
        <th scope="col">{table === 'holding' ? '4xxxx' : '3xxxx'}</th>
        <th scope="col">Raw (hex)</th>
        <th scope="col">Value ({type}{wide ? ' ' + order : ''})</th>
      </tr>
    </thead>
    <tbody>
      {#each rows as r (r.index)}
        <tr>
          <td class="mono num">{startAddress === null ? `+${r.index}` : startAddress + r.index}</td>
          <td class="mono num">
            {startAddress === null ? '—' : formatModicon(table, startAddress + r.index)}
          </td>
          <td class="mono">{r.raw}</td>
          <td class="mono num" class:warn={r.value === null}>{r.text}</td>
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
    font-weight: 600;
  }
  .num,
  th:nth-child(-n + 2) {
    text-align: right;
  }
  .warn {
    color: var(--warn);
  }
  .sr {
    position: absolute;
    left: -9999px;
  }
</style>
