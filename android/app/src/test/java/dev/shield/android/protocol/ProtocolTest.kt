package dev.shield.android.protocol

import java.io.File
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.descriptors.elementDescriptors
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Decodes the samples the desktop tests also check against the schema. */
class ProtocolTest {
    private val dir = File(System.getProperty("shield.protocolDir") ?: error("shield.protocolDir not set"))

    private fun samples(name: String): List<Pair<String, JsonObject>> =
        (ProtocolJson.parseToJsonElement(File(dir, "examples/$name").readText()) as JsonArray).map {
            val o = it.jsonObject
            o.getValue("name").jsonPrimitive.content to o.getValue("message").jsonObject
        }

    @Test
    fun decodesAndReencodesEveryValidSample() {
        val valid = samples("valid.json")
        assertTrue(valid.size >= 25)
        for ((name, json) in valid) {
            val frame = runCatching { ProtocolJson.decodeFromJsonElement(Frame.serializer(), json) }
                .getOrElse { throw AssertionError("$name: ${it.message}", it) }
            val back = ProtocolJson.encodeToJsonElement(Frame.serializer(), frame)
            assertEquals(name, norm(json), norm(back))
        }
    }

    /** 41 and 41.0 are the same number on the wire */
    private fun norm(e: JsonElement): Any? = when (e) {
        is JsonObject -> e.mapValues { norm(it.value) }
        is JsonArray -> e.map { norm(it) }
        is JsonPrimitive -> if (e.isString) e.content else e.doubleOrNull ?: e.content
    }

    @OptIn(ExperimentalSerializationApi::class)
    @Test
    fun coversEveryFrameTypeInTheSchema() {
        val schema = ProtocolJson.parseToJsonElement(File(dir, "schema/v0.json").readText()).jsonObject
        val schemaTypes = schema.getValue("\$defs").jsonObject.values.mapNotNull {
            it.jsonObject["properties"]?.jsonObject?.get("type")?.jsonObject?.get("const")?.jsonPrimitive?.content
        }.toSet()
        val kotlinTypes = Frame.serializer().descriptor.elementDescriptors
            .last().elementDescriptors.map { it.serialName }.toSet()
        assertEquals(schemaTypes, kotlinTypes)
    }

    @Test
    fun unknownTypeFailsToDecode() {
        val bad = samples("invalid.json").first { it.first == "unknown type" }.second
        assertTrue(runCatching { ProtocolJson.decodeFromJsonElement(Frame.serializer(), bad) }.isFailure)
    }
}
