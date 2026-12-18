"""Medidas do produto e preço específico por cliente.

Módulo puro para validar/normalizar as duas listas novas sem banco:
- ``measurements`` no produto: [{name, value, unit}] — ele define os
  nomes (cintura, quadril, gancho...), valor livre ("82", "80-84") e
  unidade livre com padrão "cm". Por produto, simples como pedido.
- ``product_prices`` no cliente: [{product_id, price}] — preço daquele
  produto para aquele cliente, usado como preço inicial do item no
  pedido (editável na hora). A existência do produto é conferida em
  ``server.py`` com os ids do catálogo.
"""
import math


def normalize_measurements(value):
    if value is None:
        return []
    if not isinstance(value, list):
        raise ValueError("A lista de medidas do produto é inválida")
    if len(value) > 30:
        raise ValueError("O produto pode ter no máximo 30 medidas")
    measurements = []
    seen_names = set()
    for entry in value:
        if not isinstance(entry, dict):
            raise ValueError("Medida do produto inválida")
        name = str(entry.get("name") or "").strip()
        measure_value = str(entry.get("value") or "").strip()
        unit = str(entry.get("unit") or "cm").strip() or "cm"
        if not name and not measure_value:
            continue  # linha em branco do formulário não salva
        if not name or not measure_value:
            raise ValueError("Informe o nome e o valor de cada medida")
        if len(name) > 60 or len(measure_value) > 40 or len(unit) > 10:
            raise ValueError("Medida do produto muito longa")
        key = name.casefold()
        if key in seen_names:
            raise ValueError(f"Medida duplicada no produto: {name}")
        seen_names.add(key)
        measurements.append({"name": name, "value": measure_value, "unit": unit})
    return measurements


def normalize_customer_product_prices(value, existing_product_ids=None):
    if value is None:
        return []
    if not isinstance(value, list):
        raise ValueError("A lista de preços do cliente é inválida")
    if len(value) > 200:
        raise ValueError("O cliente pode ter no máximo 200 preços específicos")
    prices = []
    seen_products = set()
    for entry in value:
        if not isinstance(entry, dict):
            raise ValueError("Preço específico do cliente inválido")
        product_id = str(entry.get("product_id") or "").strip()
        if not product_id:
            continue  # linha ainda sem produto escolhido não salva
        try:
            price = float(entry.get("price"))
        except (TypeError, ValueError):
            raise ValueError("Informe um preço válido para o produto do cliente") from None
        if not math.isfinite(price) or price < 0:
            raise ValueError("O preço específico do cliente não pode ser negativo")
        if product_id in seen_products:
            raise ValueError("Produto duplicado na lista de preços do cliente")
        if existing_product_ids is not None and product_id not in existing_product_ids:
            raise ValueError("Produto da lista de preços do cliente não existe no catálogo")
        seen_products.add(product_id)
        prices.append({"product_id": product_id, "price": round(price, 2)})
    return prices
