import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ETIQUETAS_DIFICULTAD } from '../../../../core/models/ruta.model';
import { ShopRuta } from '../../../../core/models/shop.model';
import { formatDuracion, formatKm, formatPrecio } from '../../../../shared/utils/formatos';

@Component({
  selector: 'app-shop-ruta-card',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './shop-ruta-card.html'
})
export class ShopRutaCard {
  readonly ruta = input.required<ShopRuta>();
  readonly etiquetas = ETIQUETAS_DIFICULTAD;
  readonly formatKm = formatKm;
  readonly formatDuracion = formatDuracion;
  readonly formatPrecio = formatPrecio;

  /** Hay salidas programadas pero ninguna con plazas: la ruta está agotada. */
  readonly agotada = computed(() => {
    const salidas = this.ruta().salidas;
    return !!salidas && salidas.total > 0 && salidas.disponibles === 0;
  });

  readonly textoSalidas = computed(() => {
    const salidas = this.ruta().salidas;
    if (!salidas) return null;
    if (salidas.disponibles > 0) {
      return `${salidas.disponibles} ${salidas.disponibles === 1 ? 'salida disponible' : 'salidas disponibles'}`;
    }
    return salidas.total > 0 ? 'Sold out' : 'Sin salidas programadas';
  });
}
