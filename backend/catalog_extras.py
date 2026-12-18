"""Medidas do produto e preço específico por cliente.

Módulo puro para validar/normalizar as duas listas novas sem banco:
- ``measurements`` no produto: [{size, name, value, unit}] — medida de
  cada tamanho da grade (cintura do P, cintura do M...); ele define os
  nomes (cintura, quadril, gancho...), valor livre ("82", "80-84") e
  unidade livre com padrão "cm". Medida antiga sem ``size`` (formato do
  PR #32) vira base de todos os tamanhos da grade ao salvar — migração
  suave, nada se perde.
- ``product_prices`` no cliente: [{product_id, price}] — preço daquele
  produto para aquele cliente, usado como preço inicial do item no
  pedido (editável na hora). A existência do produto é conferida em
  ``server.py`` com os ids do catálogo.
"""
import math


def normalize_measurements(value, sizes=None):
    """Medidas por tamanho da grade do produto.

    ``sizes`` é a grade do produto (lista de dicts ou de rótulos). Com a
    grade conhecida: o tamanho de cada medida precisa estar nela, o nome
    não pode repetir no mesmo tamanho e medida antiga sem tamanho é
    copiada para todos os tamanhos (a específica do tamanho prevalece).
    Sem a grade (``sizes=None``), só normaliza os campos.
    """
    if value is None:
        return []
    if not isinstance(value, list):
        raise ValueError("A lista de medidas do produto é inválida")
    if len(value) > 200:
        raise ValueError("O produto pode ter no máximo 200 medidas")
    grade = []
    if sizes is not None:
        for entry in sizes:
            label = str(entry.get("size") if isinstance(entry, dict) else entry or "").strip()
            if label and label.casefold() not in {item.casefold() for item in grade}:
                grade.append(label)
    cleaned = []
    for entry in value:
        if not isinstance(entry, dict):
            raise ValueError("Medida do produto inválida")
        size = str(entry.get("size") or "").strip()
        name = str(entry.get("name") or "").strip()
        measure_value = str(entry.get("value") or "").strip()
        unit = str(entry.get("unit") or "cm").strip() or "cm"
        if not name and not measure_value:
            continue  # linha em branco do formulário não salva
        if not name or not measure_value:
            raise ValueError("Informe o nome e o valor de cada medida")
        if len(size) > 30 or len(name) > 60 or len(measure_value) > 40 or len(unit) > 10:
            raise ValueError("Medida do produto muito longa")
        cleaned.append({"size": size, "name": name, "value": measure_value, "unit": unit})

    if sizes is None:
        expanded = cleaned
    elif not grade:
        for entry in cleaned:
            if entry["size"]:
                raise ValueError(
                    f"Medida {entry['name']}: o produto não tem o tamanho "
                    f"{entry['size']} na grade"
                )
        expanded = cleaned
    else:
        canonical = {label.casefold(): label for label in grade}
        legacy = [entry for entry in cleaned if not entry["size"]]
        specific = []
        for entry in cleaned:
            if not entry["size"]:
                continue
            label = canonical.get(entry["size"].casefold())
            if label is None:
                raise ValueError(
                    f"Medida {entry['name']}: o tamanho {entry['size']} "
                    "não está na grade do produto"
                )
            specific.append({**entry, "size": label})
        expanded = []
        for label in grade:
            own = [entry for entry in specific if entry["size"] == label]
            expanded.extend(own)
            own_names = {entry["name"].casefold() for entry in own}
            expanded.extend(
                {**entry, "size": label}
                for entry in legacy
                if entry["name"].casefold() not in own_names
            )
    if len(expanded) > 200:
        raise ValueError("O produto pode ter no máximo 200 medidas")
    seen = set()
    for entry in expanded:
        key = (entry["size"].casefold(), entry["name"].casefold())
        if key in seen:
            where = f"no tamanho {entry['size']}" if entry["size"] else "no produto"
            raise ValueError(f"Medida duplicada {where}: {entry['name']}")
        seen.add(key)
    return expanded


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
